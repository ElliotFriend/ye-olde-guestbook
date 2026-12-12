import { describe, expect, it } from 'vitest';
import { nativeToScVal, xdr, type Transaction } from '@stellar/stellar-sdk';
import { signerToScVal, type ContractSigner } from 'smart-account-kit';
import { readAllRules } from './accountState';
import { decodeContextRule, readAccountCode, simulatedRuleReads } from './ledgerReads';

const ACCOUNT = 'CCY5D57KH2FVFTT2V4UDGPIW6W62ALEPFD4IL364YT2UJPGEVTYCWF2Z';
const MLDSA = 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK';
const WEBAUTHN = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const POLICY = 'CDBC6OXUBOAGYGKDFQD353B45LFC3F4DPIRJWKU33LY7P3VZPHTSL2CI';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const WASM = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const address = (a: string) => nativeToScVal(a, { type: 'address' });
const u32s = (ns: number[]) => xdr.ScVal.scvVec(ns.map((n) => xdr.ScVal.scvU32(n)));
const external = (verifier: string, fill: number, length = 34): ContractSigner => ({
    tag: 'External',
    values: [verifier, Buffer.alloc(length, fill)],
});

/** A `get_context_rule` result as the contract encodes it (struct fields in symbol order). */
function ruleScVal(
    rule: {
        id: number;
        name: string;
        context: xdr.ScVal;
        signers: ContractSigner[];
        policies?: string[];
        validUntil?: number;
    },
    omit: string[] = [],
): xdr.ScVal {
    const fields: [string, xdr.ScVal][] = [
        ['context_type', rule.context],
        ['id', xdr.ScVal.scvU32(rule.id)],
        ['name', xdr.ScVal.scvString(rule.name)],
        ['policies', xdr.ScVal.scvVec((rule.policies ?? []).map(address))],
        ['policy_ids', u32s((rule.policies ?? []).map((_, i) => i))],
        ['signer_ids', u32s(rule.signers.map((_, i) => i))],
        ['signers', xdr.ScVal.scvVec(rule.signers.map(signerToScVal))],
        [
            'valid_until',
            rule.validUntil === undefined ? xdr.ScVal.scvVoid() : xdr.ScVal.scvU32(rule.validUntil),
        ],
    ];
    return xdr.ScVal.scvMap(
        fields
            .filter(([k]) => !omit.includes(k))
            .map(([key, val]) => new xdr.ScMapEntry({ key: sym(key), val })),
    );
}

const rule0 = () =>
    ruleScVal({
        id: 0,
        name: 'multisig',
        context: xdr.ScVal.scvVec([sym('Default')]),
        signers: [external(WEBAUTHN, 4, 81), external(MLDSA, 5)],
    });
const recovery = (id: number) =>
    ruleScVal({
        id,
        name: 'recovery',
        context: xdr.ScVal.scvVec([sym('CallContract'), address(ACCOUNT)]),
        signers: [external(MLDSA, 9)],
        policies: [POLICY],
    });

describe('decodeContextRule', () => {
    it('decodes rule 0 and a recovery rule like the kit', () => {
        expect(decodeContextRule(rule0())).toEqual({
            id: 0,
            name: 'multisig',
            context_type: { tag: 'Default', values: undefined },
            policies: [],
            valid_until: null,
            signers: [external(WEBAUTHN, 4, 81), external(MLDSA, 5)],
            signer_ids: [0, 1],
            policy_ids: [],
        });
        expect(decodeContextRule(recovery(2))).toMatchObject({
            id: 2,
            name: 'recovery',
            context_type: { tag: 'CallContract', values: [ACCOUNT] },
            policies: [POLICY],
            valid_until: null,
            signers: [external(MLDSA, 9)],
        });
    });

    it('reads valid_until and defaults missing id lists', () => {
        const rule = ruleScVal(
            {
                id: 3,
                name: 'x',
                context: xdr.ScVal.scvVec([sym('Default')]),
                signers: [external(MLDSA, 1)],
                validUntil: 500,
            },
            ['signer_ids', 'policy_ids'],
        );
        expect(decodeContextRule(rule)).toMatchObject({
            valid_until: 500,
            signer_ids: [],
            policy_ids: [],
        });
    });

    it('throws on a missing field or a wrong shape instead of guessing', () => {
        for (const field of ['context_type', 'id', 'name', 'policies', 'signers', 'valid_until']) {
            expect(() =>
                decodeContextRule(
                    ruleScVal(
                        {
                            id: 1,
                            name: 'x',
                            context: xdr.ScVal.scvVec([sym('Default')]),
                            signers: [],
                        },
                        [field],
                    ),
                ),
            ).toThrow(new RegExp(field));
        }
        expect(() => decodeContextRule(xdr.ScVal.scvU32(1))).toThrow(/not a map/);
        const badContext = ruleScVal({
            id: 1,
            name: 'x',
            context: xdr.ScVal.scvU32(7),
            signers: [],
        });
        expect(() => decodeContextRule(badContext)).toThrow(/context_type/);
    });
});

/**
 * A fake RPC for the account: answers `get_context_rules_count` and
 * `get_context_rule` by simulation, each at the next ledger from `ledgers`.
 */
function fakeRpc(rules: Map<number, xdr.ScVal>, ledgers: number[]) {
    const calls: string[] = [];
    const next = () => ledgers.shift() ?? 100;
    return {
        calls,
        async simulateTransaction(tx: Transaction) {
            const op = tx.operations[0] as unknown as {
                func: { invokeContract: { functionName: unknown; args: xdr.ScVal[] } };
            };
            const fn = String(op.func.invokeContract.functionName);
            calls.push(fn);
            const latestLedger = next();
            if (fn === 'get_context_rules_count') {
                return { latestLedger, result: { retval: xdr.ScVal.scvU32(rules.size), auth: [] } };
            }
            const id = (op.func.invokeContract.args[0] as unknown as { u32: number }).u32;
            const rule = rules.get(id);
            if (!rule) return { latestLedger, error: 'HostError: Error(Contract, #3000)' };
            return { latestLedger, result: { retval: rule, auth: [] } };
        },
        async getLedgerEntries() {
            return {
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
                                            wasmHash: { toBytes: () => Buffer.from(WASM, 'hex') },
                                        },
                                    },
                                },
                            },
                        },
                    },
                ],
            };
        },
    };
}

describe('simulatedRuleReads', () => {
    it('reads every rule across a gap and reports the lowest ledger, failed reads included', async () => {
        const rules = new Map([
            [0, rule0()],
            [2, recovery(2)],
        ]);
        // count, rule 0, rule 1 (not found, from a node 3 ledgers behind), rule 2, count.
        const server = fakeRpc(rules, [110, 110, 107, 110, 111]);
        const reads = simulatedRuleReads(server as never, ACCOUNT, PASSPHRASE);
        expect(reads.lowestLedger()).toBe(Infinity);
        expect((await readAllRules(reads)).map((r) => r.id)).toEqual([0, 2]);
        expect(server.calls).toEqual([
            'get_context_rules_count',
            'get_context_rule',
            'get_context_rule',
            'get_context_rule',
            'get_context_rules_count',
        ]);
        expect(reads.lowestLedger()).toBe(107);
        expect(reads.highestLedger()).toBe(111);
    });

    it('passes on a simulation error that is not "rule not found"', async () => {
        const server = fakeRpc(new Map(), []);
        server.simulateTransaction = async () =>
            ({ latestLedger: 5, error: 'HostError: budget' }) as never;
        const reads = simulatedRuleReads(server as never, ACCOUNT, PASSPHRASE);
        await expect(readAllRules(reads)).rejects.toThrow(/budget/);
        expect(reads.lowestLedger()).toBe(5);
    });
});

describe('readAccountCode', () => {
    it('returns the code hash and the ledger the read reported', async () => {
        const server = fakeRpc(new Map(), [321]);
        await expect(readAccountCode(server as never, ACCOUNT)).resolves.toEqual({
            wasmHash: WASM,
            ledger: 321,
        });
    });
});
