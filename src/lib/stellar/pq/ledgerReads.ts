// Account reads that report the ledger they saw. The RPC is load balanced, so
// two reads a second apart can come from nodes a few ledgers apart, and a read
// from a node that is behind shows the account as it was before setup's last
// transaction. Setup needs each read's ledger to refuse such a read.
//
// The kit's rule reads drop that ledger (`rules.count` returns only the value,
// and `rules.get` simulates and decodes inside the kit), so these simulate the
// same read-only calls directly and keep the lowest and highest `latestLedger`
// any of them reported. A failed simulation counts too: "rule not found" from a node that
// is behind is as stale as a rule it returns.
// Takes everything as arguments, imports nothing from `$app/*` or the app's kit wrapper.
import {
    Account,
    BASE_FEE,
    Contract,
    Keypair,
    TransactionBuilder,
    hash,
    rpc,
    scValToNative,
    xdr,
} from '@stellar/stellar-sdk';
import { parseSignerScVal, type ContextRule } from 'smart-account-kit';
import type { RuleSource } from './accountState';

/** A source for read-only simulations: never funded, never submitted. */
const READ_SOURCE = new Account(
    Keypair.fromRawEd25519Seed(
        hash(new TextEncoder().encode('guestbook-pq-ledger-reads')),
    ).publicKey(),
    '0',
);

/** Rule reads for `readAllRules`, plus the lowest and highest ledgers they have reported so far. */
export interface LedgerTrackedRules extends RuleSource {
    /** The lowest `latestLedger` of every read so far; `Infinity` before the first. */
    lowestLedger(): number;
    /** The highest `latestLedger` of every read so far; `-Infinity` before the first. */
    highestLedger(): number;
}

type Simulator = Pick<rpc.Server, 'simulateTransaction'>;

/**
 * `get_context_rules_count` and `get_context_rule` on `contractId`, simulated
 * through `server`. Use one per account read: the lowest ledger covers every
 * call made through it.
 */
export function simulatedRuleReads(
    server: Simulator,
    contractId: string,
    networkPassphrase: string,
): LedgerTrackedRules {
    let lowest = Infinity;
    let highest = -Infinity;
    const contract = new Contract(contractId);

    async function call(fn: string, ...args: xdr.ScVal[]): Promise<xdr.ScVal> {
        const tx = new TransactionBuilder(READ_SOURCE, { fee: BASE_FEE, networkPassphrase })
            .addOperation(contract.call(fn, ...args))
            .setTimeout(30)
            .build();
        const sim = await server.simulateTransaction(tx);
        lowest = Math.min(lowest, sim.latestLedger);
        highest = Math.max(highest, sim.latestLedger);
        if (rpc.Api.isSimulationError(sim)) {
            // Same message shape as the kit's, so `readAllRules` still spots
            // "context rule not found" (Error(Contract, #3000)) in it.
            throw new Error(`Failed to read ${fn}: ${sim.error}`);
        }
        const retval = 'result' in sim ? sim.result?.retval : undefined;
        if (!retval) throw new Error(`${fn} returned no result.`);
        return retval;
    }

    return {
        lowestLedger: () => lowest,
        highestLedger: () => highest,
        rules: {
            async count() {
                return Number(scValToNative(await call('get_context_rules_count')));
            },
            async get(id) {
                return {
                    result: decodeContextRule(await call('get_context_rule', xdr.ScVal.scvU32(id))),
                };
            },
        },
    };
}

/**
 * A `get_context_rule` result as the kit's `ContextRule`. Strict: a missing
 * field or an unexpected shape throws rather than guess. Signers go through
 * the kit's own `parseSignerScVal`. `signer_ids` and `policy_ids` default to
 * empty when absent; `classifyAccount` reads neither.
 */
export function decodeContextRule(retval: xdr.ScVal): ContextRule {
    if (retval.type !== 'scvMap') throw new Error('A context rule is not a map.');
    const fields = new Map<string, xdr.ScVal>();
    for (const entry of retval.map ?? []) {
        if (entry.key.type !== 'scvSymbol') {
            throw new Error('A context rule has a field that is not named by a symbol.');
        }
        fields.set(entry.key.sym.toString(), entry.val);
    }
    const field = (name: string) => {
        const value = fields.get(name);
        if (!value) throw new Error(`A context rule has no ${name} field.`);
        return value;
    };

    const contextType = scValToNative(field('context_type')) as unknown;
    if (!Array.isArray(contextType) || typeof contextType[0] !== 'string') {
        throw new Error("A context rule's context_type is not an enum.");
    }
    const [tag, ...values] = contextType as [string, ...unknown[]];

    const id = scValToNative(field('id')) as unknown;
    const name = scValToNative(field('name')) as unknown;
    const policies = scValToNative(field('policies')) as unknown;
    const validUntil = scValToNative(field('valid_until')) as unknown;
    const signers = field('signers');
    if (typeof id !== 'number' || typeof name !== 'string') {
        throw new Error("A context rule's id or name has the wrong type.");
    }
    if (!Array.isArray(policies) || !policies.every((p) => typeof p === 'string')) {
        throw new Error("A context rule's policies are not addresses.");
    }
    if (validUntil !== null && typeof validUntil !== 'number') {
        throw new Error("A context rule's valid_until has the wrong type.");
    }
    if (signers.type !== 'scvVec') throw new Error("A context rule's signers are not a list.");
    const ids = (key: string) => (fields.has(key) ? (scValToNative(field(key)) as number[]) : []);

    return {
        id,
        name,
        context_type: {
            tag,
            values: tag === 'Default' ? undefined : values,
        } as ContextRule['context_type'],
        policies: policies as string[],
        valid_until: validUntil,
        signers: (signers.vec ?? []).map(parseSignerScVal),
        signer_ids: ids('signer_ids'),
        policy_ids: ids('policy_ids'),
    };
}

/** The account's code hash (hex) and the ledger the read reported. */
export async function readAccountCode(
    server: Pick<rpc.Server, 'getLedgerEntries'>,
    contractId: string,
): Promise<{ wasmHash: string; ledger: number }> {
    const key = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
            contract: new Contract(contractId).address().toScAddress(),
            key: xdr.ScVal.scvLedgerKeyContractInstance(),
            durability: xdr.ContractDataDurability.persistent,
        }),
    );
    const { entries, latestLedger } = await server.getLedgerEntries(key);
    // sdk 17 xdr: discriminated unions with `.type`, as in readAccountWasmHash.
    const data = entries[0]?.val;
    if (data?.type !== 'contractData' || data.contractData.val.type !== 'scvContractInstance') {
        throw new Error('The account contract has no instance entry.');
    }
    const executable = data.contractData.val.instance.executable;
    if (executable.type !== 'contractExecutableWasm') {
        throw new Error('The account contract does not run uploaded WASM code.');
    }
    return {
        wasmHash: xdr.encodeBytes(executable.wasmHash.toBytes(), 'hex'),
        ledger: latestLedger,
    };
}
