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

const BUSY_MESSAGE =
    'Setup is running in another tab or window. Finish it there, or close it and try again.';

export class SetupBusyError extends Error {
    constructor() {
        super(BUSY_MESSAGE);
        this.name = 'SetupBusyError';
    }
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
    /** One PRF ceremony with the account's passkey. The caller zeroes the output. */
    ceremony(): Promise<Uint8Array | null>;
    /** Signs under rule 0 and submits; throws `SetupTransactionError` on failure. */
    submit(tx: Tx): Promise<void>;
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

export function createSetupDeps(
    kit: SmartAccountKit,
    ctx: AccountContext,
    fns: WebAuthnFns,
    options: { signatureExpirationLedgers: number },
): SetupDeps {
    const lockName = `pq-setup:${ctx.contractId}`;
    const locks = globalThis.navigator?.locks;
    return {
        ctx,
        signatureExpirationLedgers: options.signatureExpirationLedgers,
        async readState() {
            const [rules, wasmHash] = await Promise.all([
                readAllRules(kit),
                readAccountWasmHash(kit.rpc, ctx.contractId),
            ]);
            return classifyAccount(rules, wasmHash, ctx);
        },
        async latestLedger() {
            return (await kit.rpc.getLatestLedger()).sequence;
        },
        withLock: locks
            ? (fn) => withWebLock(locks, lockName, fn)
            : (fn) => withInProcessLock(lockName, fn),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        async ceremony() {
            const credentialId = kit.credentialId;
            if (!credentialId) throw new Error('No passkey is connected.');
            return runPrfCeremony(fns, credentialId);
        },
        async submit(tx) {
            const result = await kit.signAndSubmitAdmin(tx, RULE_0);
            if (!result.success) throw new SetupTransactionError(result.error);
        },
        build: {
            upgrade: async () => (await kit.upgrade(ctx.currentWasmHash)) as Tx,
            addRecoveryRule: async (keyData) =>
                (await kit.rules.add(...recoveryRuleArgs(ctx, keyData))) as Tx,
            removeRule: async (id) => (await kit.rules.remove(id)) as Tx,
            addSigningKey: async (keyData) =>
                (await kit.signers.addBatch(
                    0,
                    [{ tag: 'External', values: [ctx.mldsaVerifier, keyData as Buffer] }],
                    { existingSignerCount: 1 },
                )) as Tx,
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

const recoveryRuleIds = (s: AccountState): number[] => {
    if (s.kind === 'recovery-added' || s.kind === 'protected') return [s.recoveryRuleId];
    if (s.kind === 'needs-repair' && s.problem === 'multiple-recovery-rules') {
        return s.recoveryRules.map((r) => r.id);
    }
    return [];
};

/**
 * Submits `tx`; if that throws, polls until the account shows the step landed
 * (returns that state) or the signed auth entry can no longer land (throws).
 * Returns null on a clean submit. A failure before signing (a dismissed
 * prompt, a cosigner refusal) can't land, so it throws at once.
 */
async function submitGuarded(
    deps: SetupDeps,
    tx: Tx,
    landed: (s: AccountState) => boolean,
): Promise<AccountState | null> {
    const expiresAfter = (await deps.latestLedger()) + deps.signatureExpirationLedgers + 1;
    try {
        await deps.submit(tx);
        return null;
    } catch (err) {
        const failure = err instanceof SetupTransactionError ? err : new SetupTransactionError(err);
        if (isPasskeyDismissal(err) || describeSigningError(err)) throw failure;
        for (;;) {
            await deps.sleep(POLL_INTERVAL_MS);
            let ledger: number;
            let state: AccountState;
            try {
                // Ledger first: if it has passed expiresAfter, a later read that
                // still shows no move means the entry can never land.
                ledger = await deps.latestLedger();
                state = await deps.readState();
            } catch {
                continue;
            }
            if (landed(state)) return state;
            if (ledger > expiresAfter) throw failure;
        }
    }
}

/** Build, submit with the in-flight guard, and return the account's new state. */
async function run(
    deps: SetupDeps,
    build: () => Promise<Tx>,
    landed: (s: AccountState) => boolean,
): Promise<AccountState> {
    const tx = await build();
    return (await submitGuarded(deps, tx, landed)) ?? (await deps.readState());
}

/** Step: upgrade legacy account code to the current code. */
export function upgradeCode(deps: SetupDeps): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await deps.readState();
        if (isCurrentCode(state)) return state;
        if (state.kind !== 'passkey-only') throw new UnexpectedAccountStateError(state);
        return run(deps, () => deps.build.upgrade(), isCurrentCode);
    });
}

/** Step: add the scoped recovery rule. */
export function addRecoveryRule(
    deps: SetupDeps,
    recoveryKeyData: Uint8Array,
): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await deps.readState();
        if (state.kind === 'recovery-added' || state.kind === 'protected') {
            if (hasRecoveryKey(state, recoveryKeyData)) return state;
            throw new RecoveryRuleMismatchError();
        }
        if (state.kind !== 'passkey-only' || state.code !== 'current') {
            throw new UnexpectedAccountStateError(state);
        }
        return run(
            deps,
            () => deps.build.addRecoveryRule(recoveryKeyData),
            (s) => s.kind !== 'passkey-only',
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
        const state = await deps.readState();
        if (state.kind === 'protected') return verify(state);
        if (state.kind !== 'recovery-added') throw new UnexpectedAccountStateError(state);
        if (!equalBytes(state.recoveryKeyData, confirmedRecoveryKeyData)) {
            throw new RecoveryRuleMismatchError();
        }
        return verify(
            await run(
                deps,
                () => deps.build.addSigningKey(signingKeyData),
                (s) => s.kind !== 'recovery-added',
            ),
        );
    });
}

/** Step: remove the recovery rule of a `recovery-added` account (a lost phrase). */
export function removeRecoveryRule(deps: SetupDeps, ruleId: number): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await deps.readState();
        if (state.kind === 'passkey-only' && state.code === 'current') return state;
        if (state.kind !== 'recovery-added' || state.recoveryRuleId !== ruleId) {
            throw new UnexpectedAccountStateError(state);
        }
        return run(
            deps,
            () => deps.build.removeRule(ruleId),
            (s) => !recoveryRuleIds(s).includes(ruleId),
        );
    });
}

/** Repair: an ML-DSA signer without a recovery rule gets its scoped recovery rule. */
export function repairAddRecoveryRule(
    deps: SetupDeps,
    recoveryKeyData: Uint8Array,
): Promise<AccountState> {
    return deps.withLock(async () => {
        const state = await deps.readState();
        if (state.kind === 'protected') {
            if (hasRecoveryKey(state, recoveryKeyData)) return state;
            throw new RecoveryRuleMismatchError();
        }
        if (state.kind !== 'needs-repair' || state.problem !== 'signer-without-recovery') {
            throw new UnexpectedAccountStateError(state);
        }
        const next = await run(
            deps,
            () => deps.build.addRecoveryRule(recoveryKeyData),
            (s) => !(s.kind === 'needs-repair' && s.problem === 'signer-without-recovery'),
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
        const state = await deps.readState();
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
            current = await run(
                deps,
                () => deps.build.removeRule(rule.id),
                (s) => !recoveryRuleIds(s).includes(rule.id),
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
                        ? `${current.state.reason} Setup only changes accounts it recognizes, so nothing was submitted.`
                        : "This account isn't in the state this step starts from, so nothing was submitted. Reload the page to see where setup stands.",
            };
        }
        if (current instanceof SetupVerificationError) {
            return {
                title: "Setup didn't check out",
                description:
                    "The transaction went through, but reading the account back didn't show the expected key. Don't rely on post-quantum protection until the settings page shows it.",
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
