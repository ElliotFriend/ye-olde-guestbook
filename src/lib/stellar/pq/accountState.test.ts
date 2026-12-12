import { describe, expect, it, vi } from 'vitest';
import type { ContextRule, ContractSigner } from 'smart-account-kit';
import {
    RECOVERY_RULE_NAME,
    classifyAccount,
    readAllRules,
    type AccountContext,
} from './accountState';
import { KEY_DATA_LENGTH, LAYOUT_V1, PARAM_ML_DSA_65 } from './mldsaSigner';

const ctx: AccountContext = {
    contractId: 'CACCOUNT',
    mldsaVerifier: 'CMLDSA',
    webauthnVerifier: 'CWEBAUTHN',
    scopePolicy: 'CSCOPE',
    currentWasmHash: 'c514d35e',
    legacyWasmHash: '1b5f4534',
};

function mldsaKey(seed: number): Uint8Array {
    const k = new Uint8Array(KEY_DATA_LENGTH).fill(seed);
    k[32] = LAYOUT_V1;
    k[33] = PARAM_ML_DSA_65;
    return k;
}
const passkey = (v = ctx.webauthnVerifier): ContractSigner => ({
    tag: 'External',
    values: [v, new Uint8Array(65).fill(4)],
});
const mldsa = (seed = 1, v = ctx.mldsaVerifier): ContractSigner => ({
    tag: 'External',
    values: [v, mldsaKey(seed)],
});

function rule0(over: Partial<ContextRule> = {}): ContextRule {
    return {
        id: 0,
        name: 'default',
        context_type: { tag: 'Default', values: undefined },
        signers: [passkey()],
        policies: [],
        signer_ids: [],
        policy_ids: [],
        valid_until: null,
        ...over,
    };
}
function recovery(id = 1, over: Partial<ContextRule> = {}): ContextRule {
    return {
        id,
        name: RECOVERY_RULE_NAME,
        context_type: { tag: 'CallContract', values: [ctx.contractId] },
        signers: [mldsa(9)],
        policies: [ctx.scopePolicy],
        signer_ids: [],
        policy_ids: [],
        valid_until: null,
        ...over,
    };
}
const classify = (rules: ContextRule[], hash = ctx.currentWasmHash) =>
    classifyAccount(rules, hash, ctx);
const reasonOf = (rules: ContextRule[], hash?: string) => {
    const s = classify(rules, hash);
    expect(s.kind).toBe('unrecognized');
    return s.kind === 'unrecognized' ? s.reason : '';
};

describe('classifyAccount', () => {
    it('legacy passkey-only', () => {
        expect(classify([rule0()], ctx.legacyWasmHash)).toEqual({
            kind: 'passkey-only',
            code: 'legacy',
        });
    });
    it('current passkey-only', () => {
        expect(classify([rule0()])).toEqual({ kind: 'passkey-only', code: 'current' });
    });
    it('recovery-added', () => {
        const s = classify([rule0(), recovery(1)]);
        expect(s).toMatchObject({ kind: 'recovery-added', recoveryRuleId: 1 });
        expect(s.kind === 'recovery-added' && s.recoveryKeyData).toEqual(mldsaKey(9));
    });
    it('protected', () => {
        const s = classify([rule0({ signers: [passkey(), mldsa(1)] }), recovery(2)]);
        expect(s).toMatchObject({ kind: 'protected', recoveryRuleId: 2 });
        expect(s.kind === 'protected' && s.signingKeyData).toEqual(mldsaKey(1));
    });
    it('accepts valid_until undefined and null', () => {
        const u = { valid_until: undefined } as unknown as Partial<ContextRule>;
        expect(classify([rule0(u), recovery(1, u)]).kind).toBe('recovery-added');
        expect(
            classify([rule0({ valid_until: null }), recovery(1, { valid_until: null })]).kind,
        ).toBe('recovery-added');
    });

    it('unrecognized: unknown wasm hash', () => {
        expect(reasonOf([rule0()], 'deadbeef')).toMatch(/code/);
    });
    it('unrecognized: missing rule 0', () => {
        expect(reasonOf([recovery(1)])).toMatch(/no rule 0/);
    });
    it('unrecognized: rule 0 with a policy', () => {
        expect(reasonOf([rule0({ policies: ['CP'] })])).toMatch(/policy/);
    });
    it('unrecognized: rule 0 with valid_until', () => {
        expect(reasonOf([rule0({ valid_until: 5 })])).toMatch(/expiry/);
    });
    it('unrecognized: rule 0 with two WebAuthn signers', () => {
        expect(reasonOf([rule0({ signers: [passkey(), passkey()] })])).toMatch(
            /exactly one passkey/,
        );
    });
    it('unrecognized: rule 0 with a Delegated signer', () => {
        const delegated: ContractSigner = { tag: 'Delegated', values: ['GABC'] };
        expect(reasonOf([rule0({ signers: [passkey(), delegated] })])).toMatch(
            /exactly one passkey/,
        );
    });
    it('unrecognized: rule 0 with ML-DSA behind another verifier', () => {
        expect(reasonOf([rule0({ signers: [passkey(), mldsa(1, 'COTHER')] })])).toMatch(
            /exactly one passkey/,
        );
    });
    it('unrecognized: a second recovery rule plus a malformed one', () => {
        const bad = recovery(2, { policies: [] });
        expect(reasonOf([rule0(), recovery(1), bad])).toMatch(/Rule 2/);
    });
    it('unrecognized: recovery rule without the policy', () => {
        expect(reasonOf([rule0(), recovery(1, { policies: [] })])).toMatch(/scope policy/);
    });
    it('unrecognized: recovery rule with an extra policy', () => {
        expect(reasonOf([rule0(), recovery(1, { policies: [ctx.scopePolicy, 'CEXTRA'] })])).toMatch(
            /scope policy/,
        );
    });
    it('unrecognized: recovery rule with the wrong policy', () => {
        expect(reasonOf([rule0(), recovery(1, { policies: ['COTHER'] })])).toMatch(/scope policy/);
    });
    it('unrecognized: recovery ML-DSA signer behind another verifier', () => {
        expect(reasonOf([rule0(), recovery(1, { signers: [mldsa(9, 'COTHER')] })])).toMatch(
            /ML-DSA signer/,
        );
    });
    it('unrecognized: recovery rule with two signers', () => {
        expect(reasonOf([rule0(), recovery(1, { signers: [mldsa(9), passkey()] })])).toMatch(
            /ML-DSA signer/,
        );
    });
    it('unrecognized: recovery rule with valid_until', () => {
        expect(reasonOf([rule0(), recovery(1, { valid_until: 99 })])).toMatch(/expiry/);
    });
    it('unrecognized: recovery rule of type Default', () => {
        const t = { context_type: { tag: 'Default', values: undefined } } as Partial<ContextRule>;
        expect(reasonOf([rule0(), recovery(1, t)])).toMatch(/scoped/);
    });
    it('unrecognized: recovery rule scoped to another contract', () => {
        const t = {
            context_type: { tag: 'CallContract', values: ['COTHER'] },
        } as Partial<ContextRule>;
        expect(reasonOf([rule0(), recovery(1, t)])).toMatch(/scoped/);
    });
    it('unrecognized: recovery rule with another name', () => {
        expect(reasonOf([rule0(), recovery(1, { name: 'backup' })])).toMatch(/name/);
    });
    it('unrecognized: a legacy account with a recovery rule', () => {
        expect(reasonOf([rule0(), recovery(1)], ctx.legacyWasmHash)).toMatch(/older account/);
    });
    it('unrecognized: a legacy account with an ML-DSA signer on rule 0', () => {
        expect(reasonOf([rule0({ signers: [passkey(), mldsa(1)] })], ctx.legacyWasmHash)).toMatch(
            /older account/,
        );
    });
    it('unrecognized: recovery key equal to the signing key', () => {
        expect(reasonOf([rule0({ signers: [passkey(), mldsa(9)] }), recovery(1)])).toBe(
            'The recovery key is the same as the signing key.',
        );
        expect(
            reasonOf([
                rule0({ signers: [passkey(), mldsa(9)] }),
                recovery(1),
                recovery(2, { signers: [mldsa(8)] }),
            ]),
        ).toBe('The recovery key is the same as the signing key.');
    });

    it('needs-repair: ML-DSA on rule 0 with no recovery rule', () => {
        expect(classify([rule0({ signers: [passkey(), mldsa(1)] })])).toEqual({
            kind: 'needs-repair',
            problem: 'signer-without-recovery',
            signingKeyData: mldsaKey(1),
        });
    });
    it('needs-repair: two valid recovery rules, without ML-DSA on rule 0', () => {
        const s = classify([rule0(), recovery(1), recovery(2, { signers: [mldsa(8)] })]);
        expect(s).toEqual({
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules: [
                { id: 1, keyData: mldsaKey(9) },
                { id: 2, keyData: mldsaKey(8) },
            ],
            signingKeyData: null,
        });
    });
    it('needs-repair: two valid recovery rules, with ML-DSA on rule 0', () => {
        const s = classify([rule0({ signers: [passkey(), mldsa(1)] }), recovery(1), recovery(2)]);
        expect(s).toMatchObject({
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            signingKeyData: mldsaKey(1),
        });
    });
});

describe('readAllRules', () => {
    const notFound = () =>
        new Error(
            'Failed to fetch context rule 1: HostError: Error(Contract, #3000)\n\nEvent log (newest first): ...',
        );
    // `count` is the number of live rules (testnet: 2 -> 1 after a remove), not
    // the next ID, so live rules can sit at IDs at or above it.
    const kitWith = (get: (id: number) => Promise<{ result: ContextRule }>, count = 3) =>
        ({ rules: { count: vi.fn(async () => count), get: vi.fn(get) } }) as never;
    const liveAt =
        (...ids: number[]) =>
        async (id: number) => {
            if (!ids.includes(id)) throw notFound();
            return { result: rule0({ id }) };
        };

    it('skips not-found IDs', async () => {
        const kit = kitWith(liveAt(0, 2, 3), 3);
        expect((await readAllRules(kit)).map((r) => r.id)).toEqual([0, 2, 3]);
    });
    it('finds a rule re-added above a removed one (count 2, IDs 0 and 2)', async () => {
        const kit = kitWith(liveAt(0, 2), 2);
        expect((await readAllRules(kit)).map((r) => r.id)).toEqual([0, 2]);
    });
    it('stops once it has found count rules', async () => {
        const get = liveAt(0, 1);
        const kit = kitWith(get, 2);
        expect((await readAllRules(kit)).map((r) => r.id)).toEqual([0, 1]);
        expect(
            (kit as { rules: { get: ReturnType<typeof vi.fn> } }).rules.get,
        ).toHaveBeenCalledTimes(2);
    });
    it('recognizes a typed ContractError and a wrapped cause', async () => {
        const typed = Object.assign(new Error('The specified context rule does not exist.'), {
            name: 'ContractError',
            contractCode: 3000,
        });
        const wrapped = new Error('read failed', { cause: notFound() });
        for (const e of [typed, wrapped]) {
            const kit = kitWith(async (id) => {
                if (id === 1) throw e;
                return { result: rule0({ id }) };
            }, 2);
            expect((await readAllRules(kit)).map((r) => r.id)).toEqual([0, 2]);
        }
    });
    it('aborts on any other error', async () => {
        const kit = kitWith(async (id) => {
            if (id === 1) throw new Error('Failed to fetch: Error(Contract, #3002)');
            return { result: rule0({ id }) };
        });
        await expect(readAllRules(kit)).rejects.toThrow(/#3002/);
        const net = kitWith(async () => {
            throw new Error('network down');
        });
        await expect(readAllRules(net)).rejects.toThrow('network down');
    });
    it('reads past long gaps', async () => {
        const kit = kitWith(liveAt(0, 40), 2);
        expect((await readAllRules(kit)).map((r) => r.id)).toEqual([0, 40]);
    });
    it('reads exactly 64 consecutive gaps, and throws at 65', async () => {
        expect((await readAllRules(kitWith(liveAt(0, 65), 2))).map((r) => r.id)).toEqual([0, 65]);
        await expect(readAllRules(kitWith(liveAt(0, 66), 2))).rejects.toThrow(/found 1 of 2/);
    });
    it('rescans when a rule is added during the scan', async () => {
        const live = [0, 2];
        let scanned = false;
        const counts = [2, 3, 3];
        const count = vi.fn(async () => counts.shift() ?? 3);
        const get = vi.fn(async (id: number) => {
            // The new rule lands (at ID 3) after the first count read.
            if (!scanned && id === 2) {
                scanned = true;
                live.push(3);
            }
            if (!live.includes(id)) throw notFound();
            return { result: rule0({ id }) };
        });
        const kit = { rules: { count, get } } as never;
        expect((await readAllRules(kit)).map((r) => r.id)).toEqual([0, 2, 3]);
        expect(count).toHaveBeenCalledTimes(3);
    });
    it('throws when the count never settles', async () => {
        let n = 1;
        const kit = {
            rules: {
                count: vi.fn(async () => n++),
                get: vi.fn(async (id: number) => ({ result: rule0({ id }) })),
            },
        } as never;
        await expect(readAllRules(kit)).rejects.toThrow(/kept changing/);
    });
    it('throws instead of guessing when count rules never turn up', async () => {
        // A rule removed between the count and the scan, or a far larger gap.
        const kit = kitWith(liveAt(0), 2);
        await expect(readAllRules(kit)).rejects.toThrow(/found 1 of 2/);
    });
});
