// Reads a smart account's context rules and decides whether they are exactly
// what the guestbook creates. Setup refuses anything else, so this is the
// safety gate: when in doubt, `unrecognized`.
// Pure except for the two reads. Takes everything as arguments, imports nothing
// from `$app/*` or the app's kit wrapper.
import { xdr, type rpc } from '@stellar/stellar-sdk';
import type { ContextRule, ContractSigner, SmartAccountKit } from 'smart-account-kit';
import { hasMlDsaKeyLayout, isGuestbookMlDsaSigner } from './mldsaSigner';

export const RECOVERY_RULE_NAME = 'recovery';

/** OZ smart account `ContextRuleNotFound`, SmartAccount family (smart-account-kit contract-errors). */
const CONTEXT_RULE_NOT_FOUND = 3000;

export interface AccountContext {
    contractId: string;
    mldsaVerifier: string;
    webauthnVerifier: string;
    scopePolicy: string;
    currentWasmHash: string;
    legacyWasmHash: string;
}

export type AccountState =
    | { kind: 'passkey-only'; code: 'legacy' | 'current' }
    | { kind: 'recovery-added'; recoveryRuleId: number; recoveryKeyData: Uint8Array }
    | {
          kind: 'protected';
          recoveryRuleId: number;
          recoveryKeyData: Uint8Array;
          signingKeyData: Uint8Array;
      }
    | { kind: 'needs-repair'; problem: 'signer-without-recovery'; signingKeyData: Uint8Array }
    | {
          kind: 'needs-repair';
          problem: 'multiple-recovery-rules';
          recoveryRules: { id: number; keyData: Uint8Array }[];
          signingKeyData: Uint8Array | null;
      }
    | { kind: 'unrecognized'; reason: string };

/** Hex wasm hash of the contract's code, from its instance entry. */
export async function readAccountWasmHash(rpc: rpc.Server, contractId: string): Promise<string> {
    const entry = await rpc.getContractData(contractId, xdr.ScVal.scvLedgerKeyContractInstance());
    // sdk 17 xdr: discriminated unions with `.type`, as in the kit's readInstanceWasmHash.
    if (
        entry.val.type !== 'contractData' ||
        entry.val.contractData.val.type !== 'scvContractInstance'
    ) {
        throw new Error('The account contract has no instance entry.');
    }
    const executable = entry.val.contractData.val.instance.executable;
    if (executable.type !== 'contractExecutableWasm') {
        throw new Error('The account contract does not run uploaded WASM code.');
    }
    return xdr.encodeBytes(executable.wasmHash.toBytes(), 'hex');
}

function isRuleNotFound(err: unknown): boolean {
    const seen = new Set<unknown>();
    let cur: unknown = err;
    while (cur && typeof cur === 'object' && !seen.has(cur)) {
        seen.add(cur);
        const e = cur as { contractCode?: unknown; message?: unknown; cause?: unknown };
        if (e.contractCode === CONTEXT_RULE_NOT_FOUND) return true;
        if (
            typeof e.message === 'string' &&
            new RegExp(`Error\\(Contract,\\s*#${CONTEXT_RULE_NOT_FOUND}\\)`).test(e.message)
        ) {
            return true;
        }
        cur = e.cause;
    }
    return false;
}

/**
 * Reads rule IDs 0 .. count-1. Only "context rule not found" means the ID is
 * absent (a deleted rule leaves a gap); any other error aborts. Not
 * `kit.rules.list()`: it gives up after three misses, treats transient errors as
 * misses, and drops expired rules, any of which could hide a recovery rule.
 */
export async function readAllRules(kit: Pick<SmartAccountKit, 'rules'>): Promise<ContextRule[]> {
    const count = Number(await kit.rules.count());
    const rules: ContextRule[] = [];
    for (let id = 0; id < count; id++) {
        try {
            const { result } = await kit.rules.get(id);
            rules.push(result);
        } catch (err) {
            if (isRuleNotFound(err)) continue;
            throw err;
        }
    }
    return rules;
}

const unrecognized = (reason: string): AccountState => ({ kind: 'unrecognized', reason });
const hasNoExpiry = (rule: ContextRule) => rule.valid_until == null;
const keyDataOf = (signer: ContractSigner) => new Uint8Array(signer.values[1] as Uint8Array);

function isWebAuthnSigner(signer: ContractSigner, ctx: AccountContext): boolean {
    return (
        signer.tag === 'External' &&
        signer.values[0] === ctx.webauthnVerifier &&
        !hasMlDsaKeyLayout(signer)
    );
}

/** The recovery rule's key_data, or a reason it is not a guestbook recovery rule. */
function checkRecoveryRule(
    rule: ContextRule,
    ctx: AccountContext,
): { keyData: Uint8Array } | { reason: string } {
    const label = `Rule ${rule.id}`;
    if (
        rule.context_type.tag !== 'CallContract' ||
        rule.context_type.values[0] !== ctx.contractId
    ) {
        return {
            reason: `${label} is not a guestbook recovery rule: it is not scoped to this account.`,
        };
    }
    if (rule.name !== RECOVERY_RULE_NAME) {
        return {
            reason: `${label} is not a guestbook recovery rule: its name is not "${RECOVERY_RULE_NAME}".`,
        };
    }
    if (!hasNoExpiry(rule)) {
        return {
            reason: `${label} is a recovery rule with an expiry, which the guestbook never creates.`,
        };
    }
    const [signer, ...extraSigners] = rule.signers;
    if (!signer || extraSigners.length > 0 || !isGuestbookMlDsaSigner(signer, ctx.mldsaVerifier)) {
        return {
            reason: `${label} is a recovery rule that does not have exactly one guestbook ML-DSA signer.`,
        };
    }
    if (rule.policies.length !== 1 || rule.policies[0] !== ctx.scopePolicy) {
        return {
            reason: `${label} is a recovery rule without exactly the guestbook scope policy.`,
        };
    }
    return { keyData: keyDataOf(signer) };
}

export function classifyAccount(
    rules: ContextRule[],
    wasmHash: string,
    ctx: AccountContext,
): AccountState {
    const hash = wasmHash.toLowerCase();
    const legacy = hash === ctx.legacyWasmHash.toLowerCase();
    if (!legacy && hash !== ctx.currentWasmHash.toLowerCase()) {
        return unrecognized('This account runs contract code the guestbook does not recognize.');
    }

    const rule0 = rules.find((r) => r.id === 0);
    if (!rule0)
        return unrecognized('This account has no rule 0, so it is not a guestbook account.');
    if (rule0.context_type.tag !== 'Default') {
        return unrecognized('Rule 0 is not the default rule.');
    }
    if (rule0.policies.length > 0)
        return unrecognized('Rule 0 has a policy, which the guestbook never adds.');
    if (!hasNoExpiry(rule0))
        return unrecognized('Rule 0 has an expiry, which the guestbook never sets.');

    const webauthn = rule0.signers.filter((s) => isWebAuthnSigner(s, ctx));
    const mldsa = rule0.signers.filter((s) => isGuestbookMlDsaSigner(s, ctx.mldsaVerifier));
    if (
        webauthn.length !== 1 ||
        webauthn.length + mldsa.length !== rule0.signers.length ||
        mldsa.length > 1
    ) {
        return unrecognized(
            'Rule 0 does not have exactly one passkey (and at most one guestbook ML-DSA key), so it was not made by the guestbook.',
        );
    }
    const signingKeyData = mldsa[0] ? keyDataOf(mldsa[0]) : null;

    const others = rules.filter((r) => r.id !== 0);
    if (legacy && (others.length > 0 || signingKeyData)) {
        return unrecognized('This older account has rules the guestbook did not create.');
    }

    const recoveryRules: { id: number; keyData: Uint8Array }[] = [];
    for (const rule of others) {
        const checked = checkRecoveryRule(rule, ctx);
        if ('reason' in checked) return unrecognized(checked.reason);
        recoveryRules.push({ id: rule.id, keyData: checked.keyData });
    }

    if (legacy) return { kind: 'passkey-only', code: 'legacy' };

    if (recoveryRules.length > 1) {
        return {
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules,
            signingKeyData,
        };
    }
    const recovery = recoveryRules[0];
    if (!recovery) {
        return signingKeyData
            ? { kind: 'needs-repair', problem: 'signer-without-recovery', signingKeyData }
            : { kind: 'passkey-only', code: 'current' };
    }
    return signingKeyData
        ? {
              kind: 'protected',
              recoveryRuleId: recovery.id,
              recoveryKeyData: recovery.keyData,
              signingKeyData,
          }
        : {
              kind: 'recovery-added',
              recoveryRuleId: recovery.id,
              recoveryKeyData: recovery.keyData,
          };
}
