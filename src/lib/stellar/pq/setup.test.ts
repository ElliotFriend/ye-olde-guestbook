import { afterEach, describe, expect, it, vi } from 'vitest';

// Pass-through spy, so a test can see when key derivation runs.
vi.mock('./derive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./derive')>();
    return { ...actual, deriveSigningSeed: vi.fn(actual.deriveSigningSeed) };
});
import { xdr, type contract } from '@stellar/stellar-sdk';
import type { SmartAccountKit } from 'smart-account-kit';
import type { AccountContext, AccountState } from './accountState';
import { RECOVERY_RULE_NAME } from './accountState';
import { MlDsaKeyMismatchError, PrfUnavailableError } from './cosigner';
import { InvalidRecoveryPhraseError, deriveSigningSeed, generateRecoveryPhrase } from './derive';
import { MlDsaSigner } from './mldsaSigner';
import {
    RecoveryRuleMismatchError,
    SetupBusyError,
    SetupTransactionError,
    SetupVerificationError,
    StaleReadError,
    UnexpectedAccountStateError,
    UnstablePrfError,
    WalletChangedError,
    addRecoveryRule,
    addSigningKey,
    createSetupDeps,
    deriveStableSigningKey,
    describeSetupError,
    recoveryKeyDataFromPhrase,
    recoveryRuleArgs,
    removeRecoveryRule,
    repairAddRecoveryRule,
    repairKeepRecoveryRule,
    upgradeCode,
    withInProcessLock,
    stateFingerprint,
    withWebLock,
    type PendingSubmit,
    type SetupDeps,
} from './setup';

const ctx: AccountContext = {
    contractId: 'CCY5D57KH2FVFTT2V4UDGPIW6W62ALEPFD4IL364YT2UJPGEVTYCWF2Z',
    mldsaVerifier: 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK',
    webauthnVerifier: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
    scopePolicy: 'CDBC6OXUBOAGYGKDFQD353B45LFC3F4DPIRJWKU33LY7P3VZPHTSL2CI',
    currentWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
    legacyWasmHash: '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a',
};

const EXPIRY = 60;
const key = (b: number) => new Uint8Array(34).fill(b);
const prf = (b: number) => new Uint8Array(32).fill(b);
const allZero = (bytes: Uint8Array) => bytes.every((b) => b === 0);

type Tx =
    | { op: 'upgrade' }
    | { op: 'addRecoveryRule'; keyData: Uint8Array; args: ReturnType<typeof recoveryRuleArgs> }
    | { op: 'removeRule'; id: number }
    | { op: 'addSigningKey'; keyData: Uint8Array };

type SubmitMode =
    | { kind: 'ok' }
    | { kind: 'fail' }
    | { kind: 'land-then-throw' }
    | { kind: 'land-after-polls'; polls: number }
    | { kind: 'block'; release: Promise<void> };

/**
 * An in-memory account. `submit` applies the built "transaction" to the state,
 * and can be told to fail, to land but throw, or to land a few polls later.
 * The chain keeps every state by ledger; a transaction lands in the current
 * ledger, and each `sleep` closes one. `lagReads` makes the next reads come
 * from a node that many ledgers behind.
 */
function fakeDeps(
    initial: AccountState,
    opts: {
        ceremonies?: (Uint8Array | null)[];
        /** Replaces the key_data the chain records for addSigningKey (read-back mismatch). */
        recordedSigningKey?: Uint8Array;
    } = {},
) {
    let state = initial;
    let nextRuleId = 1;
    let ledger = 1000;
    const history: { ledger: number; state: AccountState }[] = [{ ledger: 0, state: initial }];
    const lags: number[] = [];
    /** Per read: how far the freshest part of the read is ahead of its stalest part. */
    const spreads: number[] = [];
    let floor = 0;
    let inFlight: { tx: Tx; pollsLeft: number } | null = null;
    let marker: PendingSubmit | null = null;
    const submitted: Tx[] = [];
    const expirations: number[] = [];
    const pollErrors: unknown[] = [];
    const modes: SubmitMode[] = [];
    const ceremonies = [...(opts.ceremonies ?? [])];
    const sleeps: number[] = [];
    let switched = false;
    let waits = 0;
    /** The guard createSetupDeps puts in front of every wallet-bound call. */
    const guard = () => {
        if (switched) throw new WalletChangedError();
    };

    function apply(tx: Tx) {
        applyToState(tx);
        history.push({ ledger, state });
    }

    /** The state a node at `at` shows: the last one recorded at or before it. */
    const stateAt = (at: number) => history.filter((h) => h.ledger <= at).at(-1)!.state;

    function applyToState(tx: Tx) {
        const s = state;
        switch (tx.op) {
            case 'upgrade':
                if (s.kind === 'passkey-only' && s.code === 'legacy') {
                    state = { kind: 'passkey-only', code: 'current' };
                }
                return;
            case 'addRecoveryRule': {
                const id = nextRuleId++;
                if (s.kind === 'passkey-only') {
                    state = {
                        kind: 'recovery-added',
                        recoveryRuleId: id,
                        recoveryKeyData: tx.keyData,
                    };
                } else if (s.kind === 'needs-repair' && s.problem === 'signer-without-recovery') {
                    state = {
                        kind: 'protected',
                        recoveryRuleId: id,
                        recoveryKeyData: tx.keyData,
                        signingKeyData: s.signingKeyData,
                    };
                }
                return;
            }
            case 'removeRule':
                if (s.kind === 'recovery-added' && s.recoveryRuleId === tx.id) {
                    state = { kind: 'passkey-only', code: 'current' };
                } else if (s.kind === 'needs-repair' && s.problem === 'multiple-recovery-rules') {
                    const left = s.recoveryRules.filter((r) => r.id !== tx.id);
                    if (left.length > 1) {
                        state = { ...s, recoveryRules: left };
                    } else if (s.signingKeyData) {
                        state = {
                            kind: 'protected',
                            recoveryRuleId: left[0].id,
                            recoveryKeyData: left[0].keyData,
                            signingKeyData: s.signingKeyData,
                        };
                    } else {
                        state = {
                            kind: 'recovery-added',
                            recoveryRuleId: left[0].id,
                            recoveryKeyData: left[0].keyData,
                        };
                    }
                }
                return;
            case 'addSigningKey':
                if (s.kind === 'recovery-added') {
                    state = {
                        kind: 'protected',
                        recoveryRuleId: s.recoveryRuleId,
                        recoveryKeyData: s.recoveryKeyData,
                        signingKeyData: opts.recordedSigningKey ?? tx.keyData,
                    };
                } else if (s.kind === 'passkey-only' && s.code === 'current') {
                    // The chain doesn't check setup's order: this is the bad outcome.
                    state = {
                        kind: 'needs-repair',
                        problem: 'signer-without-recovery',
                        signingKeyData: tx.keyData,
                    };
                }
                return;
        }
    }

    const asTx = (tx: Tx) => tx as unknown as contract.AssembledTransaction<unknown>;

    const deps: SetupDeps = {
        ctx,
        signatureExpirationLedgers: EXPIRY,
        async readState() {
            guard();
            if (inFlight && --inFlight.pollsLeft <= 0) {
                apply(inFlight.tx);
                inFlight = null;
            }
            const at = ledger - (lags.shift() ?? 0);
            const highest = Math.min(ledger, at + (spreads.shift() ?? 0));
            // The rules come from the freshest node; the code read from the stalest.
            return { state: stateAt(highest), ledger: at, highestLedger: highest };
        },
        async latestLedger() {
            return ledger;
        },
        withLock: (fn) => withInProcessLock(`pq-setup:${ctx.contractId}`, fn),
        async sleep(ms) {
            sleeps.push(ms);
            ledger += 1;
        },
        async ceremony() {
            guard();
            const next = ceremonies.shift();
            if (next === undefined) throw new Error('unexpected ceremony');
            return next;
        },
        pending: {
            get: () => marker,
            set: (p) => {
                marker = p;
            },
            clear: () => {
                marker = null;
            },
        },
        floor: {
            get: () => floor,
            raise: (n) => {
                floor = Math.max(floor, n);
            },
        },
        onPollError: (err) => pollErrors.push(err),
        onWaiting: () => {
            waits++;
        },
        async submit(raw, expiration) {
            guard();
            const tx = raw as unknown as Tx;
            submitted.push(tx);
            expirations.push(expiration);
            const mode = modes.shift() ?? { kind: 'ok' };
            switch (mode.kind) {
                case 'ok':
                    apply(tx);
                    return ledger;
                case 'fail':
                    throw new SetupTransactionError(new Error('relayer timeout'));
                case 'land-then-throw':
                    apply(tx);
                    throw new SetupTransactionError(new Error('relayer timeout'));
                case 'land-after-polls':
                    inFlight = { tx, pollsLeft: mode.polls };
                    throw new SetupTransactionError(new Error('relayer timeout'));
                case 'block':
                    await mode.release;
                    apply(tx);
                    return ledger;
            }
        },
        build: {
            upgrade: async () => (guard(), asTx({ op: 'upgrade' })),
            addRecoveryRule: async (keyData) => (
                guard(),
                asTx({ op: 'addRecoveryRule', keyData, args: recoveryRuleArgs(ctx, keyData) })
            ),
            removeRule: async (id) => (guard(), asTx({ op: 'removeRule', id })),
            addSigningKey: async (keyData) => (guard(), asTx({ op: 'addSigningKey', keyData })),
        },
    };

    return {
        deps,
        submitted,
        sleeps,
        expirations,
        pollErrors,
        get state() {
            return state;
        },
        get marker() {
            return marker;
        },
        get floor() {
            return floor;
        },
        get ledger() {
            return ledger;
        },
        /** The next reads come from a node this many ledgers behind, one lag per read. */
        lagReads(...behind: number[]) {
            lags.push(...behind);
        },
        /** The next reads mix nodes: their freshest part is this many ledgers ahead of the stalest. */
        spreadReads(...ahead: number[]) {
            spreads.push(...ahead);
        },
        get waits() {
            return waits;
        },
        /** The kit now holds a different wallet than the one setup started for. */
        switchWallet() {
            switched = true;
        },
        /** A transaction an earlier page submitted, landing on the n-th state read. */
        landAfterPolls(tx: Tx, polls: number) {
            inFlight = { tx, pollsLeft: polls };
        },
        setLedger(n: number) {
            ledger = n;
        },
        nextSubmit(mode: SubmitMode) {
            modes.push(mode);
        },
        setNextRuleId(id: number) {
            nextRuleId = id;
        },
    };
}

async function publicKeyFor(prfByte: number): Promise<Uint8Array> {
    const seed = await deriveSigningSeed(prf(prfByte), ctx.contractId);
    const signer = MlDsaSigner.fromSeed(seed, ctx.mldsaVerifier);
    signer.dispose();
    return signer.publicKey;
}

const legacy: AccountState = { kind: 'passkey-only', code: 'legacy' };
const current: AccountState = { kind: 'passkey-only', code: 'current' };
const recoveryAdded = (k = key(9), id = 1): AccountState => ({
    kind: 'recovery-added',
    recoveryRuleId: id,
    recoveryKeyData: k,
});
const protectedState = (rk = key(9), sk = key(5)): AccountState => ({
    kind: 'protected',
    recoveryRuleId: 1,
    recoveryKeyData: rk,
    signingKeyData: sk,
});

describe('deriveStableSigningKey', () => {
    it('returns the public key and key_data when both ceremonies match', async () => {
        const { deps } = fakeDeps(current, { ceremonies: [prf(3), prf(3)] });
        const { publicKey, keyData } = await deriveStableSigningKey(deps);
        const expected = await publicKeyFor(3);
        expect(publicKey).toEqual(expected);
        const seed = await deriveSigningSeed(prf(3), ctx.contractId);
        const signer = MlDsaSigner.fromSeed(seed, ctx.mldsaVerifier);
        signer.dispose();
        expect(keyData).toEqual(signer.keyData);
    });

    it('uses the first output it is given and runs one ceremony', async () => {
        const { deps } = fakeDeps(current, { ceremonies: [prf(4)] });
        const { publicKey } = await deriveStableSigningKey(deps, prf(4));
        expect(publicKey).toEqual(await publicKeyFor(4));
        // A second ceremony would throw "unexpected ceremony".
    });

    it('runs the confirming ceremony before any key derivation when given the first output', async () => {
        const seeds = vi.mocked(deriveSigningSeed);
        seeds.mockClear();
        let derivationsBeforeCeremony = -1;
        const deps = {
            ctx,
            ceremony: async () => {
                derivationsBeforeCeremony = seeds.mock.calls.length;
                return prf(4);
            },
        };
        const { publicKey } = await deriveStableSigningKey(deps, prf(4));
        expect(derivationsBeforeCeremony).toBe(0);
        expect(seeds).toHaveBeenCalledTimes(2);
        expect(publicKey).toEqual(await publicKeyFor(4));
    });

    it('rejects with UnstablePrfError when the keys differ', async () => {
        const { deps } = fakeDeps(current, { ceremonies: [prf(3), prf(4)] });
        await expect(deriveStableSigningKey(deps)).rejects.toBeInstanceOf(UnstablePrfError);
    });

    it('rejects with PrfUnavailableError when a ceremony returns null', async () => {
        const first = fakeDeps(current, { ceremonies: [null] });
        await expect(deriveStableSigningKey(first.deps)).rejects.toBeInstanceOf(
            PrfUnavailableError,
        );
        const second = fakeDeps(current, { ceremonies: [prf(3), null] });
        await expect(deriveStableSigningKey(second.deps)).rejects.toBeInstanceOf(
            PrfUnavailableError,
        );
    });

    it('zeroes every PRF output it was handed', async () => {
        const given = prf(6);
        const second = prf(6);
        const { deps } = fakeDeps(current, { ceremonies: [second] });
        await deriveStableSigningKey(deps, given);
        expect(allZero(given)).toBe(true);
        expect(allZero(second)).toBe(true);

        const a = prf(6);
        const b = prf(7);
        const unstable = fakeDeps(current, { ceremonies: [a, b] });
        await expect(deriveStableSigningKey(unstable.deps)).rejects.toThrow();
        expect(allZero(a)).toBe(true);
        expect(allZero(b)).toBe(true);
    });
});

describe('upgradeCode', () => {
    it('upgrades a legacy account', async () => {
        const f = fakeDeps(legacy);
        await expect(upgradeCode(f.deps)).resolves.toEqual(current);
        expect(f.submitted.map((t) => t.op)).toEqual(['upgrade']);
    });

    it('skips when already current', async () => {
        const f = fakeDeps(current);
        await expect(upgradeCode(f.deps)).resolves.toEqual(current);
        expect(f.submitted).toEqual([]);
    });
});

describe('addRecoveryRule', () => {
    it('adds the scoped rule', async () => {
        const f = fakeDeps(current);
        const state = await addRecoveryRule(f.deps, key(9));
        expect(state).toEqual(recoveryAdded(key(9)));
        const tx = f.submitted[0];
        expect(tx.op).toBe('addRecoveryRule');
        if (tx.op !== 'addRecoveryRule') return;
        const [contextType, name, signers, policies] = tx.args;
        expect(contextType).toEqual({ tag: 'CallContract', values: [ctx.contractId] });
        expect(name).toBe(RECOVERY_RULE_NAME);
        expect(signers).toEqual([{ tag: 'External', values: [ctx.mldsaVerifier, key(9)] }]);
        expect([...policies.keys()]).toEqual([ctx.scopePolicy]);
        expect((policies.get(ctx.scopePolicy) as xdr.ScVal).toXDR('base64')).toBe(
            xdr.ScVal.scvVoid().toXDR('base64'),
        );
    });

    it('skips when already done', async () => {
        const f = fakeDeps(recoveryAdded(key(9)));
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(f.submitted).toEqual([]);
    });

    it('throws RecoveryRuleMismatchError for a different key', async () => {
        const f = fakeDeps(recoveryAdded(key(9)));
        await expect(addRecoveryRule(f.deps, key(8))).rejects.toBeInstanceOf(
            RecoveryRuleMismatchError,
        );
        expect(f.submitted).toEqual([]);
    });
});

describe('addSigningKey', () => {
    it('refuses without a confirmed recovery key', async () => {
        const f = fakeDeps(recoveryAdded(key(9)));
        await expect(addSigningKey(f.deps, key(5), key(8))).rejects.toBeInstanceOf(
            RecoveryRuleMismatchError,
        );
        expect(f.submitted).toEqual([]);
    });

    it('adds the signer and verifies the final state', async () => {
        const f = fakeDeps(recoveryAdded(key(9)));
        await expect(addSigningKey(f.deps, key(5), key(9))).resolves.toEqual(
            protectedState(key(9), key(5)),
        );
        expect(f.submitted.map((t) => t.op)).toEqual(['addSigningKey']);
    });

    it('skips when already done', async () => {
        const f = fakeDeps(protectedState(key(9), key(5)));
        await expect(addSigningKey(f.deps, key(5), key(9))).resolves.toEqual(
            protectedState(key(9), key(5)),
        );
        expect(f.submitted).toEqual([]);
        await expect(addSigningKey(f.deps, key(6), key(9))).rejects.toBeInstanceOf(
            SetupVerificationError,
        );
    });

    it('throws SetupVerificationError when the read-back differs', async () => {
        const f = fakeDeps(recoveryAdded(key(9)), { recordedSigningKey: key(7) });
        await expect(addSigningKey(f.deps, key(5), key(9))).rejects.toBeInstanceOf(
            SetupVerificationError,
        );
    });
});

describe('removeRecoveryRule', () => {
    it('removes the rule from a recovery-added account', async () => {
        const f = fakeDeps(recoveryAdded(key(9), 1));
        await expect(removeRecoveryRule(f.deps, 1)).resolves.toEqual(current);
    });

    it('refuses on a protected account', async () => {
        const f = fakeDeps(protectedState());
        await expect(removeRecoveryRule(f.deps, 1)).rejects.toBeInstanceOf(
            UnexpectedAccountStateError,
        );
        expect(f.submitted).toEqual([]);
    });
});

describe('every step', () => {
    it('throws UnexpectedAccountStateError on an unrecognized account and submits nothing', async () => {
        const f = fakeDeps({ kind: 'unrecognized', reason: 'Rule 0 has a policy.' });
        const steps = [
            () => upgradeCode(f.deps),
            () => addRecoveryRule(f.deps, key(9)),
            () => addSigningKey(f.deps, key(5), key(9)),
            () => removeRecoveryRule(f.deps, 1),
            () => repairAddRecoveryRule(f.deps, key(9)),
            () => repairKeepRecoveryRule(f.deps, key(9)),
        ];
        for (const step of steps) {
            const err = await step().catch((e: unknown) => e);
            expect(err).toBeInstanceOf(UnexpectedAccountStateError);
            expect((err as UnexpectedAccountStateError).state.kind).toBe('unrecognized');
        }
        expect(f.submitted).toEqual([]);
    });
});

describe('in-flight guard', () => {
    it('resume after a landed-but-thrown submit re-reads and continues', async () => {
        const f = fakeDeps(current);
        f.nextSubmit({ kind: 'land-then-throw' });
        // The first poll sees the rule, so the step reports success.
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        // A retry of the same step skips, and setup continues.
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        await expect(addSigningKey(f.deps, key(5), key(9))).resolves.toEqual(
            protectedState(key(9), key(5)),
        );
        expect(f.submitted.map((t) => t.op)).toEqual(['addRecoveryRule', 'addSigningKey']);
    });

    it('retry is blocked while a submit may still land', async () => {
        const f = fakeDeps(current);
        f.nextSubmit({ kind: 'land-after-polls', polls: 2 });
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(f.submitted).toHaveLength(1);
        expect(f.sleeps).toEqual([5000, 5000]);

        const g = fakeDeps(legacy);
        g.nextSubmit({ kind: 'fail' });
        const err = await upgradeCode(g.deps).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SetupTransactionError);
        expect(g.submitted).toHaveLength(1);
        // The entry expires at ledger 1000 + 60; polled until the ledger passed it plus a 2-ledger margin.
        expect(g.expirations).toEqual([1000 + EXPIRY]);
        expect(g.sleeps).toHaveLength(EXPIRY + 3);
        expect(g.state).toEqual(legacy);
        expect(g.marker).toBeNull();
    });

    it('does not poll when the passkey prompt was dismissed', async () => {
        const f = fakeDeps(legacy);
        const dismissed = Object.assign(new Error('dismissed'), { name: 'NotAllowedError' });
        f.deps.submit = async () => {
            throw new SetupTransactionError(dismissed);
        };
        await expect(upgradeCode(f.deps)).rejects.toBeInstanceOf(SetupTransactionError);
        expect(f.sleeps).toEqual([]);
        expect(f.marker).toBeNull();
    });

    it('does not poll when the cosigner refused before signing', async () => {
        for (const refusal of [new PrfUnavailableError(), new MlDsaKeyMismatchError()]) {
            const f = fakeDeps(legacy);
            const kitError = Object.assign(new Error('Signing failed'), { cause: refusal });
            f.deps.submit = async () => {
                throw new SetupTransactionError(kitError);
            };
            await expect(upgradeCode(f.deps)).rejects.toBeInstanceOf(SetupTransactionError);
            expect(f.sleeps).toEqual([]);
            expect(f.marker).toBeNull();
        }
    });

    it('keeps polling through read errors and reports each one', async () => {
        const f = fakeDeps(current);
        f.nextSubmit({ kind: 'land-after-polls', polls: 1 });
        const read = f.deps.readState;
        let failures = 0;
        f.deps.readState = async () => {
            // Fail the second and third reads: the first two polls.
            failures++;
            if (failures === 2 || failures === 3) throw new Error('network down');
            return read();
        };
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(f.pollErrors).toHaveLength(2);
        expect(f.sleeps).toHaveLength(3);
        expect(f.submitted).toHaveLength(1);
    });

    it('a pending marker from a previous page blocks a resubmit until expiry', async () => {
        const f = fakeDeps(current);
        f.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        });
        const err = await addRecoveryRule(f.deps, key(9)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SetupTransactionError);
        expect(f.submitted).toEqual([]);
        expect(f.sleeps).toHaveLength(EXPIRY + 3);
        expect(f.marker).toBeNull();
        // Once it can no longer land, a retry submits.
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(f.submitted).toHaveLength(1);
    });

    it('a pending marker is cleared when the state moved', async () => {
        const f = fakeDeps(current);
        f.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        });
        f.landAfterPolls(
            {
                op: 'addRecoveryRule',
                keyData: key(9),
                args: recoveryRuleArgs(ctx, key(9)),
            },
            3,
        );
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(f.submitted).toEqual([]);
        expect(f.marker).toBeNull();
        // The read that saw the move (ledger 1002) is the new floor.
        expect(f.floor).toBe(1002);

        // Already moved by the time the page loaded: no polling at all.
        const g = fakeDeps(recoveryAdded(key(9)));
        g.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        });
        await expect(addRecoveryRule(g.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(g.sleeps).toEqual([]);
        expect(g.marker).toBeNull();
    });

    it('reports waiting after a failed submit and on resume, not on a clean submit', async () => {
        const f = fakeDeps(legacy);
        await upgradeCode(f.deps);
        expect(f.waits).toBe(0);

        const g = fakeDeps(current);
        g.nextSubmit({ kind: 'land-after-polls', polls: 2 });
        await addRecoveryRule(g.deps, key(9));
        expect(g.waits).toBe(1);

        const h = fakeDeps(current);
        h.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        });
        await addRecoveryRule(h.deps, key(9)).catch(() => undefined);
        expect(h.waits).toBe(1);
    });

    it('a wallet switch while polling throws WalletChangedError and keeps the marker', async () => {
        const f = fakeDeps(current);
        f.nextSubmit({ kind: 'land-after-polls', polls: 5 });
        const sleep = f.deps.sleep;
        f.deps.sleep = async (ms) => {
            await sleep(ms);
            f.switchWallet();
        };
        const err = await addRecoveryRule(f.deps, key(9)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(WalletChangedError);
        expect(f.pollErrors).toEqual([]);
        expect(f.marker).toMatchObject({
            step: 'addRecoveryRule',
            from: stateFingerprint(current),
        });

        // Same on resume: the other wallet's rules never clear this account's marker.
        const g = fakeDeps(current);
        const marker = {
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        };
        g.deps.pending.set(marker);
        g.deps.sleep = async () => g.switchWallet();
        await expect(addRecoveryRule(g.deps, key(9))).rejects.toBeInstanceOf(WalletChangedError);
        expect(g.marker).toEqual(marker);
        expect(g.submitted).toEqual([]);
    });

    it('a wallet switch before submitting clears the marker and submits nothing', async () => {
        const f = fakeDeps(legacy);
        const latestLedger = f.deps.latestLedger;
        f.deps.latestLedger = async () => {
            f.switchWallet();
            return latestLedger();
        };
        await expect(upgradeCode(f.deps)).rejects.toBeInstanceOf(WalletChangedError);
        expect(f.submitted).toEqual([]);
        expect(f.sleeps).toEqual([]);
        expect(f.marker).toBeNull();
    });

    it('a build whose simulation failed never sets the marker or polls', async () => {
        const f = fakeDeps(legacy);
        f.deps.build.upgrade = async () => {
            throw new SetupTransactionError(new Error('simulation failed'));
        };
        let set = false;
        const pendingSet = f.deps.pending.set;
        f.deps.pending.set = (p) => {
            set = true;
            pendingSet(p);
        };
        await expect(upgradeCode(f.deps)).rejects.toBeInstanceOf(SetupTransactionError);
        expect(set).toBe(false);
        expect(f.sleeps).toEqual([]);
        expect(f.submitted).toEqual([]);
    });

    it('sets the marker before submitting and clears it after', async () => {
        const f = fakeDeps(legacy);
        let seen: PendingSubmit | null = null;
        const submit = f.deps.submit;
        f.deps.submit = async (tx, expiration) => {
            seen = f.deps.pending.get();
            return submit(tx, expiration);
        };
        await upgradeCode(f.deps);
        expect(seen).toEqual({
            step: 'upgradeCode',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(legacy),
        });
        expect(f.marker).toBeNull();
    });
});

describe('read floor', () => {
    /** A lost-phrase removal of rule 1 (recovery key 8) that lands in ledger 1000. */
    async function afterRemoval() {
        const f = fakeDeps(recoveryAdded(key(8), 1));
        await expect(removeRecoveryRule(f.deps, 1)).resolves.toEqual(current);
        expect(f.floor).toBe(1000);
        return f;
    }

    it('scenario B: a stale read after the removal never lets add_signer run', async () => {
        // Without a floor, a node one ledger behind still shows the old recovery
        // rule, the old phrase matches it, and the signer lands with no recovery.
        const unguarded = await afterRemoval();
        unguarded.lagReads(1);
        const noFloor = { ...unguarded.deps, floor: { get: () => 0, raise: () => undefined } };
        await addSigningKey(noFloor, key(5), key(8)).catch(() => undefined);
        expect(unguarded.state).toMatchObject({ problem: 'signer-without-recovery' });

        // With it, the stale read is refused and read again; the fresh one shows passkey-only.
        const f = await afterRemoval();
        f.lagReads(1);
        await expect(addSigningKey(f.deps, key(5), key(8))).rejects.toBeInstanceOf(
            UnexpectedAccountStateError,
        );
        expect(f.sleeps).toEqual([5000]);
        expect(f.submitted.map((t) => t.op)).toEqual(['removeRule']);
        expect(f.state).toEqual(current);

        // A node that stays behind ends in a clear error, never a pass.
        const g = await afterRemoval();
        g.lagReads(...Array<number>(20).fill(50));
        await expect(addSigningKey(g.deps, key(5), key(8))).rejects.toBeInstanceOf(StaleReadError);
        expect(g.sleeps).toHaveLength(11);
        expect(g.submitted.map((t) => t.op)).toEqual(['removeRule']);
    });

    it('re-reads after a confirmed success until a read at or above the landed ledger shows the move', async () => {
        const f = fakeDeps(current);
        const submit = f.deps.submit;
        f.deps.submit = async (tx, expiration) => {
            const landed = await submit(tx, expiration);
            f.lagReads(1);
            return landed;
        };
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
        expect(f.sleeps).toEqual([5000]);
        expect(f.floor).toBe(1000);
        expect(f.marker).toBeNull();

        // Bounded: a read that never catches up is an error, with the floor kept.
        const g = fakeDeps(current);
        const submitG = g.deps.submit;
        g.deps.submit = async (tx, expiration) => {
            const landed = await submitG(tx, expiration);
            g.lagReads(...Array<number>(20).fill(50));
            return landed;
        };
        await expect(addRecoveryRule(g.deps, key(9))).rejects.toBeInstanceOf(StaleReadError);
        expect(g.floor).toBe(1000);
        expect(g.marker).toBeNull();
        expect(g.submitted).toHaveLength(1);
    });

    it('a stale read that looks like a move is not taken for one while waiting', async () => {
        const f = await afterRemoval();
        // A later page's addRecoveryRule (key 9) that never landed.
        f.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        });
        // The first polls come from a node behind the floor, which still shows rule 1 (key 8).
        f.lagReads(0, ...Array<number>(5).fill(10));
        const err = await addRecoveryRule(f.deps, key(9)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SetupTransactionError);
        expect(err).not.toBeInstanceOf(RecoveryRuleMismatchError);
        expect(f.submitted.map((t) => t.op)).toEqual(['removeRule']);
        expect(f.marker).toBeNull();
    });

    it('raises the floor to the freshest part of a read that saw a move, not its stalest', async () => {
        // The removal lands in ledger 1000, but the submit reports a failure.
        const f = fakeDeps(recoveryAdded(key(8), 1));
        f.nextSubmit({ kind: 'land-then-throw' });
        // The poll that sees the move mixes a node at 1001 (rules) with one at 996 (code).
        f.lagReads(0, 5);
        f.spreadReads(0, 5);
        await expect(removeRecoveryRule(f.deps, 1)).resolves.toEqual(current);
        expect(f.floor).toBe(1001);
        // A later read from a node at 999 still shows the old rule: refused, never acted on.
        f.lagReads(2);
        await expect(addSigningKey(f.deps, key(5), key(8))).rejects.toBeInstanceOf(
            UnexpectedAccountStateError,
        );
        expect(f.submitted.map((t) => t.op)).toEqual(['removeRule']);

        // Same at step start: a mixed read that shows an earlier page's move.
        const g = fakeDeps(current);
        g.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(recoveryAdded(key(8), 1)),
        });
        g.lagReads(4);
        g.spreadReads(4);
        await addRecoveryRule(g.deps, key(9));
        expect(g.submitted.map((t) => t.op)).toEqual(['addRecoveryRule']);
        // The move read's freshest part was at 1000; the submit then landed there too.
        expect(g.floor).toBe(1000);
    });

    it('waiting gives up after too many reads below the floor and keeps the marker', async () => {
        const f = await afterRemoval();
        const marker = {
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        };
        f.deps.pending.set(marker);
        // The start read is fresh; every poll after it comes from far behind.
        f.lagReads(0, ...Array<number>(40).fill(500));
        await expect(addRecoveryRule(f.deps, key(9))).rejects.toBeInstanceOf(StaleReadError);
        expect(f.sleeps).toHaveLength(12);
        expect(f.marker).toEqual(marker);
        expect(f.submitted.map((t) => t.op)).toEqual(['removeRule']);
    });

    it("decides expiry from the read's own ledger, not a separate latest-ledger call", async () => {
        const f = fakeDeps(current);
        f.deps.pending.set({
            step: 'addRecoveryRule',
            expiresAfter: 1000 + EXPIRY + 1,
            from: stateFingerprint(current),
        });
        // Another node is far ahead; it must not end the wait.
        f.deps.latestLedger = async () => 1_000_000;
        // Every read comes from a node 5 ledgers behind the tip.
        f.lagReads(...Array<number>(EXPIRY + 20).fill(5));
        const err = await addRecoveryRule(f.deps, key(9)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SetupTransactionError);
        expect(f.submitted).toEqual([]);
        // Read ledger = tip - 5 must pass 1000 + 60 + 2, so the tip reaches 1068.
        expect(f.sleeps).toHaveLength(EXPIRY + 8);
    });
});

describe('lock', () => {
    it('a concurrent step gets SetupBusyError and submits nothing', async () => {
        const f = fakeDeps(legacy);
        let release!: () => void;
        f.nextSubmit({ kind: 'block', release: new Promise<void>((r) => (release = r)) });
        const first = upgradeCode(f.deps);
        await Promise.resolve();
        await expect(addRecoveryRule(f.deps, key(9))).rejects.toBeInstanceOf(SetupBusyError);
        release();
        await expect(first).resolves.toEqual(current);
        expect(f.submitted.map((t) => t.op)).toEqual(['upgrade']);
        // The lock is free again.
        await expect(addRecoveryRule(f.deps, key(9))).resolves.toEqual(recoveryAdded(key(9)));
    });

    it('SetupBusyError when the lock is held', async () => {
        const f = fakeDeps(legacy);
        let release!: () => void;
        const held = withInProcessLock(
            `pq-setup:${ctx.contractId}`,
            () => new Promise<void>((r) => (release = r)),
        );
        await expect(upgradeCode(f.deps)).rejects.toBeInstanceOf(SetupBusyError);
        expect(f.submitted).toEqual([]);
        release();
        await held;
    });

    it('withWebLock throws SetupBusyError when the lock is not granted', async () => {
        const requests: unknown[] = [];
        const locks = {
            request: async (
                name: string,
                options: unknown,
                cb: (lock: Lock | null) => Promise<unknown>,
            ) => {
                requests.push([name, options]);
                return cb(null);
            },
        } as unknown as LockManager;
        let ran = false;
        await expect(
            withWebLock(locks, 'pq-setup:X', async () => {
                ran = true;
            }),
        ).rejects.toBeInstanceOf(SetupBusyError);
        expect(ran).toBe(false);
        expect(requests).toEqual([['pq-setup:X', { ifAvailable: true }]]);
    });
});

describe('repairs', () => {
    it('repairAddRecoveryRule restores protected', async () => {
        const f = fakeDeps({
            kind: 'needs-repair',
            problem: 'signer-without-recovery',
            signingKeyData: key(5),
        });
        await expect(repairAddRecoveryRule(f.deps, key(9))).resolves.toEqual(
            protectedState(key(9), key(5)),
        );
        expect(f.submitted.map((t) => t.op)).toEqual(['addRecoveryRule']);
    });

    it('repairKeepRecoveryRule removes only the other rules', async () => {
        const f = fakeDeps({
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules: [
                { id: 1, keyData: key(1) },
                { id: 2, keyData: key(9) },
                { id: 3, keyData: key(3) },
            ],
            signingKeyData: null,
        });
        await expect(repairKeepRecoveryRule(f.deps, key(9))).resolves.toEqual(
            recoveryAdded(key(9), 2),
        );
        expect(f.submitted).toEqual([
            { op: 'removeRule', id: 1 },
            { op: 'removeRule', id: 3 },
        ]);
    });

    it('repairKeepRecoveryRule stops before building the second removal after a wallet switch', async () => {
        const f = fakeDeps({
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules: [
                { id: 1, keyData: key(1) },
                { id: 2, keyData: key(9) },
                { id: 3, keyData: key(3) },
            ],
            signingKeyData: null,
        });
        const built: number[] = [];
        const removeRule = f.deps.build.removeRule;
        f.deps.build.removeRule = async (id) => {
            const tx = await removeRule(id);
            built.push(id);
            return tx;
        };
        const submit = f.deps.submit;
        f.deps.submit = async (tx, expiration) => {
            const landed = await submit(tx, expiration);
            f.switchWallet();
            return landed;
        };
        await expect(repairKeepRecoveryRule(f.deps, key(9))).rejects.toBeInstanceOf(
            WalletChangedError,
        );
        expect(built).toEqual([1]);
        expect(f.submitted).toEqual([{ op: 'removeRule', id: 1 }]);
    });

    it('repairKeepRecoveryRule removes nothing when no rule matches', async () => {
        const f = fakeDeps({
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules: [
                { id: 1, keyData: key(1) },
                { id: 2, keyData: key(2) },
            ],
            signingKeyData: key(5),
        });
        await expect(repairKeepRecoveryRule(f.deps, key(9))).rejects.toBeInstanceOf(
            RecoveryRuleMismatchError,
        );
        expect(f.submitted).toEqual([]);
    });
});

describe('recoveryKeyDataFromPhrase', () => {
    it('accepts an uppercase phrase', async () => {
        const phrase = generateRecoveryPhrase();
        const lower = await recoveryKeyDataFromPhrase(phrase, ctx.contractId, ctx.mldsaVerifier);
        const upper = await recoveryKeyDataFromPhrase(
            `  ${phrase.toUpperCase()} `,
            ctx.contractId,
            ctx.mldsaVerifier,
        );
        expect(upper).toEqual(lower);
        expect(upper).toHaveLength(34);
    });

    it('rejects an invalid phrase', async () => {
        await expect(
            recoveryKeyDataFromPhrase('not a phrase', ctx.contractId, ctx.mldsaVerifier),
        ).rejects.toBeInstanceOf(InvalidRecoveryPhraseError);
    });
});

describe('createSetupDeps', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const call = vi.fn();
    const fakeKit = (contractId: string | undefined) =>
        ({
            contractId,
            credentialId: 'cred',
            rpc: { getLatestLedger: async () => ({ sequence: 1 }), getLedgerEntries: call },
            upgrade: call,
            rules: { add: call, remove: call, get: call, getAll: call, count: call },
            signers: { addBatch: call },
            signAndSubmitAdmin: call,
        }) as unknown as SmartAccountKit;
    const webAuthn = { startAuthentication: call, startRegistration: call } as never;
    const options = { signatureExpirationLedgers: EXPIRY };

    it('refuses every wallet-bound call once the kit holds another wallet', async () => {
        for (const id of ['COTHER', undefined]) {
            call.mockClear();
            const deps = createSetupDeps(fakeKit(id), ctx, webAuthn, options);
            const attempts: (() => Promise<unknown>)[] = [
                () => deps.readState(),
                () => deps.ceremony(),
                () => deps.submit({} as never, 5),
                () => deps.build.upgrade(),
                () => deps.build.addRecoveryRule(key(9)),
                () => deps.build.removeRule(1),
                () => deps.build.addSigningKey(key(5)),
            ];
            for (const attempt of attempts) {
                await expect(attempt()).rejects.toBeInstanceOf(WalletChangedError);
            }
            expect(call).not.toHaveBeenCalled();
            // The ledger isn't the wallet's, so it still reads.
            await expect(deps.latestLedger()).resolves.toBe(1);
        }
    });

    /** A kit whose RPC answers the account reads: no rules, current code, ledgers from `ledgers`. */
    const readableKit = (ledgers: number[], onSimulate?: () => void) => {
        const next = () => ledgers.shift() ?? 100;
        const kit = {
            contractId: ctx.contractId as string | undefined,
            networkPassphrase: 'Test SDF Network ; September 2015',
            rpc: {
                simulateTransaction: async () => {
                    onSimulate?.();
                    return {
                        latestLedger: next(),
                        result: { retval: xdr.ScVal.scvU32(0), auth: [] },
                    };
                },
                // Duck-typed instance entry: readAccountCode only reads these fields.
                getLedgerEntries: async () => ({
                    latestLedger: next(),
                    entries: [
                        {
                            val: {
                                type: 'contractData',
                                contractData: {
                                    val: {
                                        type: 'scvContractInstance',
                                        instance: {
                                            executable: {
                                                type: 'contractExecutableWasm',
                                                wasmHash: {
                                                    toBytes: () =>
                                                        Buffer.from(ctx.currentWasmHash, 'hex'),
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    ],
                }),
            },
        };
        return kit;
    };

    it('refuses a rule read that the wallet switched under', async () => {
        const kit = readableKit([], () => {
            // The switch lands while the rules are being read.
            kit.contractId = 'COTHER';
        });
        const deps = createSetupDeps(kit as unknown as SmartAccountKit, ctx, webAuthn, options);
        await expect(deps.readState()).rejects.toBeInstanceOf(WalletChangedError);

        // Without the switch the same read classifies normally.
        const steady = readableKit([]);
        const ok = createSetupDeps(steady as unknown as SmartAccountKit, ctx, webAuthn, options);
        await expect(ok.readState()).resolves.toMatchObject({ state: { kind: 'unrecognized' } });
    });

    it('reports the lowest ledger of every read it made', async () => {
        // The two rule-count simulations and the code read, in whatever order they run.
        const kit = readableKit([120, 117, 119]);
        const deps = createSetupDeps(kit as unknown as SmartAccountKit, ctx, webAuthn, options);
        await expect(deps.readState()).resolves.toMatchObject({ ledger: 117 });
    });

    it('keeps the read floor across a reload, only raises it, and keeps it when the marker clears', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (k: string) => store.get(k) ?? null,
                setItem: (k: string, v: string) => store.set(k, v),
                removeItem: (k: string) => store.delete(k),
            },
        });
        const first = createSetupDeps(fakeKit(ctx.contractId), ctx, webAuthn, options);
        expect(first.floor.get()).toBe(0);
        first.floor.raise(500);
        first.pending.set({ step: 'upgradeCode', expiresAfter: 10, from: 'x' });
        first.pending.clear();
        first.floor.raise(400);

        const reloaded = createSetupDeps(fakeKit(ctx.contractId), ctx, webAuthn, options);
        expect(reloaded.floor.get()).toBe(500);
        expect(store.get(`pq-setup-floor:${ctx.contractId}`)).toBe('500');
        // Per account.
        const other = { ...ctx, contractId: 'COTHER' };
        expect(createSetupDeps(fakeKit('COTHER'), other, webAuthn, options).floor.get()).toBe(0);
    });

    it('keeps the in-memory floor across deps for the account when localStorage refuses it', () => {
        vi.stubGlobal('window', {
            localStorage: {
                getItem: () => null,
                setItem: () => {
                    throw new Error('QuotaExceededError');
                },
                removeItem: () => undefined,
            },
        });
        const id = 'CMEMORYFLOOR';
        const other = { ...ctx, contractId: id };
        createSetupDeps(fakeKit(id), other, webAuthn, options).floor.raise(800);
        // A new start() builds new deps; the floor must still hold.
        expect(createSetupDeps(fakeKit(id), other, webAuthn, options).floor.get()).toBe(800);
        const another = { ...ctx, contractId: 'CANOTHER' };
        expect(createSetupDeps(fakeKit('CANOTHER'), another, webAuthn, options).floor.get()).toBe(
            0,
        );
    });

    it('keeps the floor in memory when localStorage refuses it', () => {
        vi.stubGlobal('window', {
            localStorage: {
                getItem: () => null,
                setItem: () => {
                    throw new Error('QuotaExceededError');
                },
                removeItem: () => undefined,
            },
        });
        const deps = createSetupDeps(fakeKit(ctx.contractId), ctx, webAuthn, options);
        deps.floor.raise(700);
        expect(deps.floor.get()).toBe(700);
    });

    it('submit returns the ledger the transaction landed in', async () => {
        const kit = fakeKit(ctx.contractId) as unknown as { signAndSubmitAdmin: unknown };
        kit.signAndSubmitAdmin = async () => ({ success: true, hash: 'h', ledger: 4321 });
        const deps = createSetupDeps(kit as SmartAccountKit, ctx, webAuthn, options);
        await expect(deps.submit({} as never, 5)).resolves.toBe(4321);

        // No ledger: not a confirmed landing, so the engine polls instead of trusting it.
        kit.signAndSubmitAdmin = async () => ({ success: true, hash: 'h' });
        await expect(deps.submit({} as never, 5)).rejects.toBeInstanceOf(SetupTransactionError);
    });

    it('a build whose simulation failed throws before anything is signed', async () => {
        const failed = {
            simulation: {
                id: '1',
                latestLedger: 9,
                events: [],
                error: 'HostError: Error(Contract, #3001)',
            },
        };
        const built = {
            simulation: {
                id: '1',
                latestLedger: 9,
                events: [],
                result: { auth: [], retval: xdr.ScVal.scvVoid() },
            },
        };
        const kit = {
            contractId: ctx.contractId,
            upgrade: async () => failed,
            rules: { add: async () => failed, remove: async () => built },
            signers: { addBatch: async () => failed },
        } as unknown as SmartAccountKit;
        const deps = createSetupDeps(kit, ctx, webAuthn, options);
        for (const build of [
            () => deps.build.upgrade(),
            () => deps.build.addRecoveryRule(key(9)),
            () => deps.build.addSigningKey(key(5)),
        ]) {
            const err = await build().catch((e: unknown) => e);
            expect(err).toBeInstanceOf(SetupTransactionError);
            expect(String((err as Error).cause)).toMatch(/#3001/);
        }
        // A good simulation passes through untouched.
        await expect(deps.build.removeRule(1)).resolves.toBe(built);
    });

    it('a stored marker wins over an older in-memory one once storage accepts writes again', () => {
        const store = new Map<string, string>();
        let refuse = true;
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (k: string) => store.get(k) ?? null,
                setItem: (k: string, v: string) => {
                    if (refuse) throw new Error('QuotaExceededError');
                    store.set(k, v);
                },
                removeItem: (k: string) => store.delete(k),
            },
        });
        const deps = createSetupDeps(fakeKit(ctx.contractId), ctx, webAuthn, options);
        deps.pending.set({ step: 'upgradeCode', expiresAfter: 10, from: 'x' });
        refuse = false;
        const newer = { step: 'addRecoveryRule', expiresAfter: 20, from: 'y' };
        deps.pending.set(newer);
        expect(deps.pending.get()).toEqual(newer);
    });

    it('keeps the pending marker in memory when localStorage refuses it', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (k: string) => store.get(k) ?? null,
                setItem: () => {
                    throw new Error('QuotaExceededError');
                },
                removeItem: (k: string) => store.delete(k),
            },
        });
        const deps = createSetupDeps(fakeKit(ctx.contractId), ctx, webAuthn, options);
        const marker = { step: 'upgradeCode', expiresAfter: 10, from: 'x' };
        expect(() => deps.pending.set(marker)).not.toThrow();
        expect(deps.pending.get()).toEqual(marker);
        deps.pending.clear();
        expect(deps.pending.get()).toBeNull();
    });

    it('uses an in-memory marker when localStorage is unavailable', () => {
        vi.stubGlobal('window', {
            get localStorage(): Storage {
                throw new Error('SecurityError');
            },
        });
        const deps = createSetupDeps(fakeKit(ctx.contractId), ctx, webAuthn, options);
        const marker = { step: 'upgradeCode', expiresAfter: 10, from: 'x' };
        deps.pending.set(marker);
        expect(deps.pending.get()).toEqual(marker);
    });
});

describe('describeSetupError', () => {
    it('unwraps a kit-wrapped cause', () => {
        const kitError = Object.assign(new Error('Signing failed'), {
            cause: new UnstablePrfError(),
        });
        const wrapped = new SetupTransactionError(kitError);
        expect(describeSetupError(wrapped)).toEqual({
            title: 'Passkey not supported',
            description:
                "This passkey didn't give the same key twice, so nothing changed. Your account stays as it is.",
        });
    });

    it('uses the verbatim copy', () => {
        expect(describeSetupError(new PrfUnavailableError())?.description).toBe(
            "This passkey can't give your account a post-quantum key, so nothing changed. Passkeys made before this feature in some password managers, 1Password among them, can't. A new passkey can, but switching passkeys isn't in the app yet.",
        );
        expect(describeSetupError(new InvalidRecoveryPhraseError())?.description).toBe(
            "That isn't a valid 24-word recovery phrase. Check each word and its order.",
        );
        expect(describeSetupError(new RecoveryRuleMismatchError())?.description).toBe(
            "That phrase doesn't match this account's recovery rule. Nothing changed.",
        );
        expect(describeSetupError(new WalletChangedError())).toEqual({
            title: 'You switched accounts',
            description:
                'You switched accounts during setup, so it stopped. Nothing was sent for the new account. Log back in to the account you were setting up to continue.',
        });
        expect(describeSetupError(new SetupTransactionError(new WalletChangedError()))?.title).toBe(
            'You switched accounts',
        );
        expect(describeSetupError(new StaleReadError())).toEqual({
            title: 'The network is behind',
            description:
                "The network kept showing your account as it was before setup's last transaction, so setup stopped rather than act on old information. Wait a minute, then reload this page to see where your account stands.",
        });
        expect(describeSetupError(new SetupBusyError())?.description).toBe(
            'Setup is running in another tab or window. Finish it there, or close it and try again.',
        );
        for (const err of [
            new SetupTransactionError(new Error('x')),
            new SetupVerificationError('x'),
            new UnexpectedAccountStateError(current),
        ]) {
            expect(describeSetupError(err)).not.toBeNull();
        }
        expect(describeSetupError(new Error('other'))).toBeNull();
    });

    it('keeps the verification and unrecognized copy neutral', () => {
        expect(describeSetupError(new SetupVerificationError('x'))?.description).toBe(
            "Reading the account back didn't show the expected keys, so setup stopped here. Reload this page to see where your account stands.",
        );
        for (const reason of ['Rule 0 has a policy.', 'Rule 0 has a policy']) {
            const copy = describeSetupError(
                new UnexpectedAccountStateError({ kind: 'unrecognized', reason }),
            )?.description;
            expect(copy).toBe(
                'Setup only changes accounts it recognizes, so nothing was submitted. What it found: Rule 0 has a policy.',
            );
        }
    });
});
