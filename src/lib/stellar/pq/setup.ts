// The setup engine: moves a smart account from passkey-only to protected
// (a scoped recovery rule, then an ML-DSA signer on rule 0) in a fixed order.
// Every mutating step runs under a per-account lock, re-reads the account
// first, skips itself when its work already landed, and refuses any state it
// doesn't start from. After a failed submit it waits until the signed auth
// entry has expired or the account moved, so a step is never submitted twice.
// Imports nothing from `$app/*` or the app's kit wrapper: the kit and the
// signature expiry arrive as arguments.
import { equalBytes } from '@noble/post-quantum/utils.js';
import { xdr, type contract } from '@stellar/stellar-sdk';
import type { SmartAccountKit, SignAndSubmitOptions } from 'smart-account-kit';
import {
    RECOVERY_RULE_NAME,
    classifyAccount,
    readAccountWasmHash,
    readAllRules,
    type AccountContext,
    type AccountState,
} from './accountState';
import { runPrfCeremony } from './ceremony';
import { PrfUnavailableError } from './cosigner';
import { InvalidRecoveryPhraseError, deriveRecoverySeed, deriveSigningSeed } from './derive';
import { describeSigningError, isPasskeyDismissal } from './errors';
import { MlDsaSigner, keyDataFor } from './mldsaSigner';
import type { WebAuthnFns } from './prf';

type Tx = contract.AssembledTransaction<unknown>;

const POLL_INTERVAL_MS = 5000;
/** Extra ledgers to wait past expiry, for RPC nodes that lag or disagree. */
const RPC_LEDGER_MARGIN = 2;

/** Every setup transaction is authorized by rule 0. Mirrors smartAccountClient's RULE_0. */
const RULE_0: Pick<SignAndSubmitOptions, 'resolveContextRuleIds'> = {
    resolveContextRuleIds: () => [0],
};

export class UnstablePrfError extends Error {
    constructor() {
        super("This passkey didn't give the same post-quantum key twice.");
        this.name = 'UnstablePrfError';
    }
}

export class UnexpectedAccountStateError extends Error {
    readonly state: AccountState;
    constructor(state: AccountState) {
        super(
            state.kind === 'unrecognized'
                ? `The account is not one setup can change: ${state.reason}`
                : `The account is in a state this step doesn't start from (${state.kind}).`,
        );
        this.name = 'UnexpectedAccountStateError';
        this.state = state;
    }
}

export class RecoveryRuleMismatchError extends Error {
    constructor() {
        super("The recovery key doesn't match this account's recovery rule.");
        this.name = 'RecoveryRuleMismatchError';
    }
}

export class SetupTransactionError extends Error {
    constructor(cause: unknown) {
        super("The setup transaction didn't go through.", { cause });
        this.name = 'SetupTransactionError';
    }
}

export class SetupVerificationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SetupVerificationError';
    }
}

/**
 * The kit now holds a different wallet than the one setup started for. Setup
 * reads and acts through the kit's current wallet, so it stops rather than
 * read or sign for the wrong account.
 */
export class WalletChangedError extends Error {
    constructor() {
        super('The connected wallet changed during setup.');
        this.name = 'WalletChangedError';
    }
}

const BUSY_MESSAGE =
    'Setup is running in another tab or window. Finish it there, or close it and try again.';

export class SetupBusyError extends Error {
    constructor() {
        super(BUSY_MESSAGE);
        this.name = 'SetupBusyError';
    }
}

/**
 * A submit that may still land: the step, the first ledger in which its signed
 * auth entry can no longer land, and the fingerprint of the state it started
 * from. Not secret.
 */
export interface PendingSubmit {
    step: string;
    expiresAfter: number;
    from: string;
}

export interface SetupDeps {
    ctx: AccountContext;
    /** The kit's auth entry lifetime, `SIGNATURE_EXPIRATION_LEDGERS`. */
    signatureExpirationLedgers: number;
    readState(): Promise<AccountState>;
    latestLedger(): Promise<number>;
    /** Runs `fn` holding the account's setup lock; throws `SetupBusyError` if it is held. */
    withLock<T>(fn: () => Promise<T>): Promise<T>;
    sleep(ms: number): Promise<void>;
    /**
     * The in-flight marker. In a browser it lives in localStorage, so it
     * survives a reload and a tab closed mid-submit. Not secret; cleared on a
     * move or on expiry, so a stale one costs at most one expiry window of waiting.
     */
    pending: {
        get(): PendingSubmit | null;
        set(p: PendingSubmit): void;
        clear(): void;
    };
    /** Called for each read error while polling, which keeps polling. */
    onPollError?(err: unknown): void;
    /** Called when a step starts waiting to see whether an earlier submit landed. */
    onWaiting?(): void;
    /** One PRF ceremony with the account's passkey. The caller zeroes the output. */
    ceremony(): Promise<Uint8Array | null>;
    /**
     * Signs under rule 0 with exactly this signature expiration ledger and
     * submits; throws `SetupTransactionError` on failure.
     */
    submit(tx: Tx, expiration: number): Promise<void>;
    build: {
        upgrade(): Promise<Tx>;
        addRecoveryRule(keyData: Uint8Array): Promise<Tx>;
        removeRule(id: number): Promise<Tx>;
        addSigningKey(keyData: Uint8Array): Promise<Tx>;
    };
}

// ---------------------------------------------------------------------------
// Locks

const heldInProcess = new Set<string>();

/** Non-blocking in-process mutex, for Node and tests: busy means throw, never wait. */
export async function withInProcessLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (heldInProcess.has(name)) throw new SetupBusyError();
    heldInProcess.add(name);
    try {
        return await fn();
    } finally {
        heldInProcess.delete(name);
    }
}

/** Web Locks with `ifAvailable`: serializes setup across tabs without queueing. */
export async function withWebLock<T>(
    locks: LockManager,
    name: string,
    fn: () => Promise<T>,
): Promise<T> {
    return locks.request(name, { ifAvailable: true }, async (lock) => {
        if (!lock) throw new SetupBusyError();
        return fn();
    }) as Promise<T>;
}

// ---------------------------------------------------------------------------
// Real wiring

/** The `kit.rules.add` arguments for a scoped recovery rule; the policy rides in the same call. */
export function recoveryRuleArgs(
    ctx: AccountContext,
    keyData: Uint8Array,
): Parameters<SmartAccountKit['rules']['add']> {
    return [
        { tag: 'CallContract', values: [ctx.contractId] },
        RECOVERY_RULE_NAME,
        [{ tag: 'External', values: [ctx.mldsaVerifier, keyData as Buffer] }],
        new Map<string, unknown>([[ctx.scopePolicy, xdr.ScVal.scvVoid()]]),
    ];
}

function memoryPendingStore(): SetupDeps['pending'] {
    let marker: PendingSubmit | null = null;
    return {
        get: () => marker,
        set: (p) => {
            marker = p;
        },
        clear: () => {
            marker = null;
        },
    };
}

/**
 * The marker in localStorage. If storage refuses a write (quota, privacy mode),
 * the marker is kept in memory instead, so it is still set before the submit
 * and still guards this page.
 */
function storagePendingStore(storage: Storage, key: string): SetupDeps['pending'] {
    const fallback = memoryPendingStore();
    return {
        get() {
            const kept = fallback.get();
            if (kept) return kept;
            try {
                const p = JSON.parse(storage.getItem(key) ?? 'null') as Partial<PendingSubmit>;
                return p &&
                    typeof p.step === 'string' &&
                    typeof p.expiresAfter === 'number' &&
                    typeof p.from === 'string'
                    ? { step: p.step, expiresAfter: p.expiresAfter, from: p.from }
                    : null;
            } catch {
                return null;
            }
        },
        set(p) {
            try {
                storage.setItem(key, JSON.stringify(p));
                // A marker kept in memory earlier must not shadow this newer one.
                fallback.clear();
            } catch {
                fallback.set(p);
            }
        },
        clear() {
            fallback.clear();
            try {
                storage.removeItem(key);
            } catch {
                // Nothing was stored, or storage is gone: either way no marker remains readable.
            }
        },
    };
}

/** localStorage in a browser, or undefined where it is missing or refused. */
function browserStorage(): Storage | undefined {
    // Only in a browser: Node 25+ warns on reading globalThis.localStorage
    // without --localstorage-file.
    if (typeof window === 'undefined') return undefined;
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

export function createSetupDeps(
    kit: SmartAccountKit,
    ctx: AccountContext,
    fns: WebAuthnFns,
    options: { signatureExpirationLedgers: number },
): SetupDeps {
    const lockName = `pq-setup:${ctx.contractId}`;
    const locks = globalThis.navigator?.locks;
    const storage = browserStorage();
    // Rules are read, and transactions built and signed, through the kit's
    // current wallet, so every such call first checks it is still this account.
    const sameWallet = () => {
        if (kit.contractId !== ctx.contractId) throw new WalletChangedError();
    };
    return {
        ctx,
        signatureExpirationLedgers: options.signatureExpirationLedgers,
        async readState() {
            sameWallet();
            const [rules, wasmHash] = await Promise.all([
                readAllRules(kit),
                readAccountWasmHash(kit.rpc, ctx.contractId),
            ]);
            // A switch during the read means the rules may be another account's.
            sameWallet();
            return classifyAccount(rules, wasmHash, ctx);
        },
        async latestLedger() {
            return (await kit.rpc.getLatestLedger()).sequence;
        },
        withLock: locks
            ? (fn) => withWebLock(locks, lockName, fn)
            : (fn) => withInProcessLock(lockName, fn),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        pending: storage
            ? storagePendingStore(storage, `pq-setup-pending:${ctx.contractId}`)
            : memoryPendingStore(),
        async ceremony() {
            sameWallet();
            const credentialId = kit.credentialId;
            if (!credentialId) throw new Error('No passkey is connected.');
            return runPrfCeremony(fns, credentialId);
        },
        async submit(tx, expiration) {
            sameWallet();
            const result = await kit.signAndSubmitAdmin(tx, { ...RULE_0, expiration });
            if (!result.success) throw new SetupTransactionError(result.error);
        },
        build: {
            async upgrade() {
                sameWallet();
                return (await kit.upgrade(ctx.currentWasmHash)) as Tx;
            },
            async addRecoveryRule(keyData) {
                sameWallet();
                return (await kit.rules.add(...recoveryRuleArgs(ctx, keyData))) as Tx;
            },
            async removeRule(id) {
                sameWallet();
                return (await kit.rules.remove(id)) as Tx;
            },
            async addSigningKey(keyData) {
                sameWallet();
                return (await kit.signers.addBatch(
                    0,
                    [{ tag: 'External', values: [ctx.mldsaVerifier, keyData as Buffer] }],
                    { existingSignerCount: 1 },
                )) as Tx;
            },
        },
    };
}

// ---------------------------------------------------------------------------
// Keys

/** The ML-DSA public key for one PRF output. Zeroes the seed and disposes the signer. */
async function signingPublicKey(prfOutput: Uint8Array, ctx: AccountContext): Promise<Uint8Array> {
    const seed = await deriveSigningSeed(prfOutput, ctx.contractId);
    try {
        const signer = MlDsaSigner.fromSeed(seed, ctx.mldsaVerifier);
        try {
            return signer.publicKey.slice();
        } finally {
            signer.dispose();
        }
    } finally {
        seed.fill(0);
    }
}

/**
 * Derives the account's ML-DSA public key from two PRF outputs and checks they
 * agree, so a provider that doesn't return a stable PRF is caught before any
 * transaction. The first output is `first` (signup's create) or a ceremony;
 * the second is always a ceremony. Every PRF output is zeroed.
 */
export async function deriveStableSigningKey(
    deps: Pick<SetupDeps, 'ctx' | 'ceremony'>,
    first?: Uint8Array,
): Promise<{ publicKey: Uint8Array; keyData: Uint8Array }> {
    let a: Uint8Array | null = first ?? null;
    let b: Uint8Array | null = null;
    try {
        if (!a) a = await deps.ceremony();
        if (!a) throw new PrfUnavailableError();
        const firstKey = await signingPublicKey(a, deps.ctx);
        a.fill(0);
        b = await deps.ceremony();
        if (!b) throw new PrfUnavailableError();
        const secondKey = await signingPublicKey(b, deps.ctx);
        if (!equalBytes(firstKey, secondKey)) throw new UnstablePrfError();
        return { publicKey: firstKey, keyData: keyDataFor(firstKey) };
    } finally {
        a?.fill(0);
        b?.fill(0);
    }
}

/** The recovery rule's key_data for a phrase (any case). Only key_data leaves. */
export async function recoveryKeyDataFromPhrase(
    phrase: string,
    contractId: string,
    verifier: string,
): Promise<Uint8Array> {
    const seed = await deriveRecoverySeed(phrase, contractId);
    try {
        const signer = MlDsaSigner.fromSeed(seed, verifier);
        try {
            return signer.keyData.slice();
        } finally {
            signer.dispose();
        }
    } finally {
        seed.fill(0);
    }
}

// ---------------------------------------------------------------------------
// Steps

const isCurrentCode = (s: AccountState) =>
    (s.kind === 'passkey-only' && s.code === 'current') ||
    s.kind === 'recovery-added' ||
    s.kind === 'protected';

const hasRecoveryKey = (s: AccountState, keyData: Uint8Array) =>
    (s.kind === 'recovery-added' || s.kind === 'protected') &&
    equalBytes(s.recoveryKeyData, keyData);

const toHex = (bytes: Uint8Array) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** A stable string for a state (key_data as hex), to tell whether the account moved. */
export function stateFingerprint(state: AccountState): string {
    return JSON.stringify(state, (_key, value: unknown) =>
        value instanceof Uint8Array ? toHex(value) : value,
    );
}

/** True once the ledger is past the marker's expiry plus the RPC margin. */
const pastExpiry = (marker: PendingSubmit, ledger: number) =>
    ledger > marker.expiresAfter - 1 + RPC_LEDGER_MARGIN;

/**
 * Polls until the account moves off `marker.from` (returns the new state) or
 * the signed entry can no longer land (returns null). Read errors are
 * reported and polling goes on: a flaky RPC must not unblock a retry early.
 * A wallet switch throws `WalletChangedError` and leaves the marker in place,
 * since another account's rules say nothing about whether this submit landed.
 */
async function waitForMove(deps: SetupDeps, marker: PendingSubmit): Promise<AccountState | null> {
    deps.onWaiting?.();
    for (;;) {
        await deps.sleep(POLL_INTERVAL_MS);
        let ledger: number;
        let state: AccountState;
        try {
            // Ledger first: if it is past expiry, a later read that still
            // shows no move means the entry can never land.
            ledger = await deps.latestLedger();
            state = await deps.readState();
        } catch (err) {
            if (err instanceof WalletChangedError) throw err;
            deps.onPollError?.(err);
            continue;
        }
        if (stateFingerprint(state) !== marker.from) return state;
        if (pastExpiry(marker, ledger)) return null;
    }
}

/**
 * Reads the account at the start of a step. If an earlier page left a submit
 * that may still land, waits for it instead of letting the step submit again:
 * a move returns the new state, and an expiry throws so the user retries.
 */
async function readSettledState(deps: SetupDeps): Promise<AccountState> {
    const marker = deps.pending.get();
    if (!marker) return deps.readState();
    const ledger = await deps.latestLedger();
    const state = await deps.readState();
    if (stateFingerprint(state) !== marker.from || pastExpiry(marker, ledger)) {
        deps.pending.clear();
        return state;
    }
    const moved = await waitForMove(deps, marker);
    deps.pending.clear();
    if (moved) return moved;
    throw new SetupTransactionError(new Error('An earlier setup transaction did not land.'));
}

/**
 * True when the submit failed before anything was signed, so it can't land.
 * Safe only because the kit's signAndSubmit raises these errors while signing,
 * before sendAndPoll (smart-account-kit dist/kit/tx-ops.js). Re-check this on
 * any kit bump or kitPatch change.
 */
const failedBeforeSigning = (err: unknown) =>
    isPasskeyDismissal(err) || describeSigningError(err) !== null;

/**
 * Builds and submits one step's transaction, then returns the account's new
 * state. The signed entry expires at a ledger fixed here, recorded in the
 * pending marker before submitting. If the submit throws, polls until the
 * account moves (success) or the entry can no longer land (throws).
 */
async function run(
    deps: SetupDeps,
    step: string,
    from: AccountState,
    build: () => Promise<Tx>,
): Promise<AccountState> {
    const tx = await build();
    const expiration = (await deps.latestLedger()) + deps.signatureExpirationLedgers;
    const marker: PendingSubmit = {
        step,
        expiresAfter: expiration + 1,
        from: stateFingerprint(from),
    };
    deps.pending.set(marker);
    try {
        await deps.submit(tx, expiration);
    } catch (err) {
        // The guard runs before anything is signed, so this submit can't land.
        if (err instanceof WalletChangedError) {
            deps.pending.clear();
            throw err;
        }
        const failure = err instanceof SetupTransactionError ? err : new SetupTransactionError(err);
        if (failedBeforeSigning(err)) {
            deps.pending.clear();
            throw failure;
        }
        const moved = await waitForMove(deps, marker);
        deps.pending.clear();
        if (moved) return moved;
        throw failure;
    }
    deps.pending.clear();
    return deps.readState();
}

/** Step: upgrade legacy account code to the current code. */
export function upgradeCode(deps: SetupDeps): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await readSettledState(deps);
        if (isCurrentCode(state)) return state;
        if (state.kind !== 'passkey-only') throw new UnexpectedAccountStateError(state);
        return run(deps, 'upgradeCode', state, () => deps.build.upgrade());
    });
}

/** Step: add the scoped recovery rule. */
export function addRecoveryRule(
    deps: SetupDeps,
    recoveryKeyData: Uint8Array,
): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await readSettledState(deps);
        if (state.kind === 'recovery-added' || state.kind === 'protected') {
            if (hasRecoveryKey(state, recoveryKeyData)) return state;
            throw new RecoveryRuleMismatchError();
        }
        if (state.kind !== 'passkey-only' || state.code !== 'current') {
            throw new UnexpectedAccountStateError(state);
        }
        return run(deps, 'addRecoveryRule', state, () =>
            deps.build.addRecoveryRule(recoveryKeyData),
        );
    });
}

/**
 * Step: add the ML-DSA signer to rule 0. Only after the recovery rule exists
 * and its key matches the one the user confirmed; the result is read back.
 */
export function addSigningKey(
    deps: SetupDeps,
    signingKeyData: Uint8Array,
    confirmedRecoveryKeyData: Uint8Array,
): Promise<AccountState> {
    const verify = (s: AccountState) => {
        if (s.kind !== 'protected' || !equalBytes(s.signingKeyData, signingKeyData)) {
            throw new SetupVerificationError(
                "The account's post-quantum key doesn't match the one setup added.",
            );
        }
        return s;
    };
    return deps.withLock(async () => {
        const state = await readSettledState(deps);
        if (state.kind === 'protected') return verify(state);
        if (state.kind !== 'recovery-added') throw new UnexpectedAccountStateError(state);
        if (!equalBytes(state.recoveryKeyData, confirmedRecoveryKeyData)) {
            throw new RecoveryRuleMismatchError();
        }
        return verify(
            await run(deps, 'addSigningKey', state, () => deps.build.addSigningKey(signingKeyData)),
        );
    });
}

/** Step: remove the recovery rule of a `recovery-added` account (a lost phrase). */
export function removeRecoveryRule(deps: SetupDeps, ruleId: number): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await readSettledState(deps);
        if (state.kind === 'passkey-only' && state.code === 'current') return state;
        if (state.kind !== 'recovery-added' || state.recoveryRuleId !== ruleId) {
            throw new UnexpectedAccountStateError(state);
        }
        return run(deps, 'removeRecoveryRule', state, () => deps.build.removeRule(ruleId));
    });
}

/** Repair: an ML-DSA signer without a recovery rule gets its scoped recovery rule. */
export function repairAddRecoveryRule(
    deps: SetupDeps,
    recoveryKeyData: Uint8Array,
): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await readSettledState(deps);
        if (state.kind === 'protected') {
            if (hasRecoveryKey(state, recoveryKeyData)) return state;
            throw new RecoveryRuleMismatchError();
        }
        if (state.kind !== 'needs-repair' || state.problem !== 'signer-without-recovery') {
            throw new UnexpectedAccountStateError(state);
        }
        const next = await run(deps, 'repairAddRecoveryRule', state, () =>
            deps.build.addRecoveryRule(recoveryKeyData),
        );
        if (next.kind !== 'protected' || !hasRecoveryKey(next, recoveryKeyData)) {
            throw new SetupVerificationError(
                "The account's recovery rule doesn't match the one setup added.",
            );
        }
        return next;
    });
}

/** Repair: keep the recovery rule the user confirmed and remove the others, one transaction each. */
export function repairKeepRecoveryRule(
    deps: SetupDeps,
    confirmedRecoveryKeyData: Uint8Array,
): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await readSettledState(deps);
        if (state.kind === 'recovery-added' || state.kind === 'protected') {
            if (hasRecoveryKey(state, confirmedRecoveryKeyData)) return state;
            throw new RecoveryRuleMismatchError();
        }
        if (state.kind !== 'needs-repair' || state.problem !== 'multiple-recovery-rules') {
            throw new UnexpectedAccountStateError(state);
        }
        const keep = state.recoveryRules.find((r) =>
            equalBytes(r.keyData, confirmedRecoveryKeyData),
        );
        if (!keep) throw new RecoveryRuleMismatchError();

        let current: AccountState = state;
        for (const rule of state.recoveryRules) {
            if (rule.id === keep.id) continue;
            current = await run(deps, 'repairKeepRecoveryRule', current, () =>
                deps.build.removeRule(rule.id),
            );
        }
        if (!hasRecoveryKey(current, confirmedRecoveryKeyData)) {
            throw new SetupVerificationError(
                "The account's remaining recovery rule isn't the one you kept.",
            );
        }
        return current;
    });
}

// ---------------------------------------------------------------------------
// Copy

/**
 * Turn a setup error into something we can show a user, walking the `cause`
 * chain like `describeSigningError`. Specific errors anywhere in the chain win
 * over the generic transaction failure that wraps them.
 *
 * @param err - The error a setup call produced
 * @returns A title and description, or `null` if none of our errors is in the
 * chain and the caller should use its own generic message
 */
export function describeSetupError(err: unknown): { title: string; description: string } | null {
    const seen = new Set<unknown>();
    let current: unknown = err;
    let transactionFailed = false;

    while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);

        if (current instanceof WalletChangedError) {
            return {
                title: 'You switched accounts',
                description:
                    'You switched accounts during setup, so it stopped. Nothing was sent for the new account. Log back in to the account you were setting up to continue.',
            };
        }
        if (current instanceof SetupBusyError) {
            return { title: 'Setup is already running', description: BUSY_MESSAGE };
        }
        if (current instanceof PrfUnavailableError) {
            return {
                title: 'Passkey not supported',
                description:
                    "This passkey can't give your account a post-quantum key, so nothing changed. Passkeys made before this feature in some password managers, 1Password among them, can't. A new passkey can, but switching passkeys isn't in the app yet.",
            };
        }
        if (current instanceof UnstablePrfError) {
            return {
                title: 'Passkey not supported',
                description:
                    "This passkey didn't give the same key twice, so nothing changed. Your account stays as it is.",
            };
        }
        if (current instanceof InvalidRecoveryPhraseError) {
            return {
                title: 'Invalid recovery phrase',
                description:
                    "That isn't a valid 24-word recovery phrase. Check each word and its order.",
            };
        }
        if (current instanceof RecoveryRuleMismatchError) {
            return {
                title: "Phrase doesn't match",
                description:
                    "That phrase doesn't match this account's recovery rule. Nothing changed.",
            };
        }
        if (current instanceof UnexpectedAccountStateError) {
            return {
                title: 'Account not ready for this step',
                description:
                    current.state.kind === 'unrecognized'
                        ? `Setup only changes accounts it recognizes, so nothing was submitted. What it found: ${current.state.reason.replace(/\.?$/, '.')}`
                        : "This account isn't in the state this step starts from, so nothing was submitted. Reload the page to see where setup stands.",
            };
        }
        if (current instanceof SetupVerificationError) {
            return {
                title: "Setup didn't check out",
                description:
                    "Reading the account back didn't show the expected keys, so setup stopped here. Reload this page to see where your account stands.",
            };
        }
        if (current instanceof SetupTransactionError) transactionFailed = true;

        current = (current as { cause?: unknown }).cause;
    }

    const signing = describeSigningError(err);
    if (signing) return signing;
    if (transactionFailed) {
        return {
            title: 'Transaction failed',
            description:
                "This step's transaction didn't go through, and it can no longer land, so nothing changed. You can try the step again.",
        };
    }
    return null;
}
