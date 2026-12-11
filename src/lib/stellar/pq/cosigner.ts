// Cosigns passkey auth entries with the account's ML-DSA-65 key. The key is
// never stored: it is re-derived from the passkey's PRF output on every
// signature, used once, and disposed.
//
// Only the `/v1` signing key is derived here. A future rotation to a `/v2`
// label has to teach this cosigner the new label (and which on-chain signer
// belongs to which version).
import type {
    ContextRule,
    ContractSigner,
    CosignAuthEntryInput,
    CosignedSignature,
} from 'smart-account-kit';
import { deriveSigningSeed } from './derive';
import { MlDsaSigner, isGuestbookMlDsaSigner } from './mldsaSigner';
import { prfOutputFrom } from './prf';

export class PrfUnavailableError extends Error {
    constructor() {
        super(
            "This passkey didn't return the secret your account's post-quantum key is derived from.",
        );
        this.name = 'PrfUnavailableError';
    }
}

export class MlDsaKeyMismatchError extends Error {
    constructor() {
        super("This passkey no longer produces your account's post-quantum key.");
        this.name = 'MlDsaKeyMismatchError';
    }
}

export interface MlDsaCosignerDeps {
    verifierAddress: string;
    getContextRule(id: number): Promise<ContextRule>;
}

function keyDataOf(signer: ContractSigner): Uint8Array {
    return (signer.values as [string, Uint8Array])[1];
}

export function createMlDsaCosigner(
    deps: MlDsaCosignerDeps,
): (input: CosignAuthEntryInput) => Promise<CosignedSignature[]> {
    return async ({ authDigest, contractId, contextRuleIds, assertion }) => {
        const rules = await Promise.all(
            [...new Set(contextRuleIds)].map((id) => deps.getContextRule(id)),
        );
        const onChain = rules
            .flatMap((rule) => rule.signers as ContractSigner[])
            .filter((signer) => isGuestbookMlDsaSigner(signer, deps.verifierAddress));
        if (onChain.length === 0) {
            // Passkey-only rule: nothing to sign, but scrub the PRF output anyway.
            prfOutputFrom(assertion)?.fill(0);
            return [];
        }

        const prf = prfOutputFrom(assertion);
        if (!prf) throw new PrfUnavailableError();

        let signer: MlDsaSigner | undefined;
        try {
            const seed = await deriveSigningSeed(prf, contractId).finally(() => prf.fill(0));
            try {
                signer = MlDsaSigner.fromSeed(seed, deps.verifierAddress);
            } finally {
                seed.fill(0);
            }
            const match = onChain.find((s) => Buffer.from(keyDataOf(s)).equals(signer!.keyData));
            if (!match) throw new MlDsaKeyMismatchError();
            return [{ signer: match, signature: signer.signAuthDigest(authDigest) }];
        } finally {
            signer?.dispose();
        }
    };
}
