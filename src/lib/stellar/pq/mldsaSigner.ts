// An ML-DSA-65 signer shaped like the kit's Ed25519Signer. It does not declare `AuthDigestSigner`,
// whose types say `Buffer`; browsers have no global Buffer, so this works in
// plain Uint8Array.
// On-chain identity: External(verifier, key_data), where
// key_data = sha256(pk) || 0x01 || 0x41 and sig_data = pk || signature.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { concatBytes } from '@noble/post-quantum/utils.js';
import { hash } from '@stellar/stellar-sdk';
import type { ContractSigner } from 'smart-account-kit';

export const LAYOUT_V1 = 0x01;
export const PARAM_ML_DSA_65 = 0x41;
export const KEY_DATA_LENGTH = 34;
export const SIG_DATA_LENGTH = 5261;

export function keyDataFor(publicKey: Uint8Array): Uint8Array {
    return concatBytes(hash(publicKey), Uint8Array.of(LAYOUT_V1, PARAM_ML_DSA_65));
}

/** True for an External signer whose key_data has the guestbook ML-DSA layout, whatever its verifier. */
export function hasMlDsaKeyLayout(signer: ContractSigner): boolean {
    if (signer.tag !== 'External') return false;
    const keyData = signer.values[1] as Uint8Array;
    return (
        keyData.length === KEY_DATA_LENGTH &&
        keyData[32] === LAYOUT_V1 &&
        keyData[33] === PARAM_ML_DSA_65
    );
}

export function isGuestbookMlDsaSigner(signer: ContractSigner, verifierAddress: string): boolean {
    return (
        signer.tag === 'External' &&
        signer.values[0] === verifierAddress &&
        hasMlDsaKeyLayout(signer)
    );
}

export class MlDsaSigner {
    #secretKey: Uint8Array;
    #disposed = false;
    readonly publicKey: Uint8Array;
    readonly keyData: Uint8Array;
    readonly signer: ContractSigner;

    private constructor(publicKey: Uint8Array, secretKey: Uint8Array, verifierAddress: string) {
        this.publicKey = publicKey;
        this.#secretKey = secretKey;
        this.keyData = keyDataFor(publicKey);
        this.signer = { tag: 'External', values: [verifierAddress, this.keyData] };
    }

    /** Derive from a 32-byte seed (FIPS 204 xi). The caller still owns the seed. */
    static fromSeed(seed: Uint8Array, verifierAddress: string): MlDsaSigner {
        const { publicKey, secretKey } = ml_dsa65.keygen(seed);
        try {
            return new MlDsaSigner(publicKey, secretKey, verifierAddress);
        } catch (err) {
            secretKey.fill(0);
            throw err;
        }
    }

    /** Hedged signing (noble's default): never pass extraEntropy. Returns pk || sig. */
    signAuthDigest(authDigest: Uint8Array): Uint8Array {
        if (this.#disposed) throw new Error('This signer has been disposed.');
        const signature = ml_dsa65.sign(authDigest, this.#secretKey);
        return concatBytes(this.publicKey, signature);
    }

    dispose(): void {
        this.#secretKey.fill(0);
        this.#disposed = true;
    }
}
