// An ML-DSA-65 signer shaped like the kit's Ed25519Signer (AuthDigestSigner).
// On-chain identity: External(verifier, key_data), where
// key_data = sha256(pk) || 0x01 || 0x41 and sig_data = pk || signature.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { hash } from '@stellar/stellar-sdk';
import type { AuthDigestSigner, ContractSigner } from 'smart-account-kit';

export const LAYOUT_V1 = 0x01;
export const PARAM_ML_DSA_65 = 0x41;
export const KEY_DATA_LENGTH = 34;
export const SIG_DATA_LENGTH = 5261;

export function keyDataFor(publicKey: Uint8Array): Buffer {
    return Buffer.concat([hash(Buffer.from(publicKey)), Buffer.from([LAYOUT_V1, PARAM_ML_DSA_65])]);
}

export function isGuestbookMlDsaSigner(signer: ContractSigner, verifierAddress: string): boolean {
    if (signer.tag !== 'External') return false;
    const [verifier, keyData] = signer.values as [string, Uint8Array];
    return (
        verifier === verifierAddress &&
        keyData.length === KEY_DATA_LENGTH &&
        keyData[32] === LAYOUT_V1 &&
        keyData[33] === PARAM_ML_DSA_65
    );
}

export class MlDsaSigner implements AuthDigestSigner {
    #secretKey: Uint8Array;
    #disposed = false;
    readonly publicKey: Uint8Array;
    readonly keyData: Buffer;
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
        return new MlDsaSigner(publicKey, secretKey, verifierAddress);
    }

    /** Hedged signing (noble's default): never pass extraEntropy. Returns pk || sig. */
    signAuthDigest(authDigest: Uint8Array): Buffer {
        if (this.#disposed) throw new Error('This signer has been disposed.');
        const signature = ml_dsa65.sign(authDigest, this.#secretKey);
        return Buffer.concat([this.publicKey, signature]);
    }

    dispose(): void {
        this.#secretKey.fill(0);
        this.#disposed = true;
    }
}
