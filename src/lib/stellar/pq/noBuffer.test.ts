// Browsers have no global `Buffer` (the client bundle no longer polyfills it),
// so the pq modules must work without one. Delete it, then import the modules
// dynamically so nothing captured it at import time.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { StrKey } from '@stellar/stellar-sdk';
import type { ContextRule, ContractSigner } from 'smart-account-kit';

const VERIFIER = 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK';
const CONTRACT = StrKey.encodeContract(new Uint8Array(32).fill(7));
const savedBuffer = globalThis.Buffer;

let cosignerMod: typeof import('./cosigner');
let signerMod: typeof import('./mldsaSigner');
let deriveMod: typeof import('./derive');

beforeAll(async () => {
    // @ts-expect-error simulating a browser
    delete globalThis.Buffer;
    cosignerMod = await import('./cosigner');
    signerMod = await import('./mldsaSigner');
    deriveMod = await import('./derive');
});

afterAll(() => {
    globalThis.Buffer = savedBuffer;
});

describe('pq modules without a global Buffer', () => {
    it('has no Buffer in this test', () => {
        expect(typeof (globalThis as { Buffer?: unknown }).Buffer).toBe('undefined');
    });

    it('derives keyData and signs in MlDsaSigner', async () => {
        const seed = await deriveMod.deriveSigningSeed(new Uint8Array(32).fill(3), CONTRACT);
        const signer = signerMod.MlDsaSigner.fromSeed(seed, VERIFIER);
        expect(signer.keyData).toHaveLength(signerMod.KEY_DATA_LENGTH);
        expect(signerMod.keyDataFor(signer.publicKey)).toEqual(signer.keyData);
        const digest = new Uint8Array(32).fill(1);
        const sig = signer.signAuthDigest(digest);
        expect(sig).toHaveLength(signerMod.SIG_DATA_LENGTH);
        signer.dispose();
    });

    it('cosigns end to end with a signature ml_dsa65 accepts', async () => {
        const prf = new Uint8Array(32).fill(9);
        const seed = await deriveMod.deriveSigningSeed(prf.slice(), CONTRACT);
        const { publicKey } = ml_dsa65.keygen(seed);
        const onChain: ContractSigner = {
            tag: 'External',
            values: [VERIFIER, signerMod.keyDataFor(publicKey)],
        };
        const cosign = cosignerMod.createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => ({ signers: [onChain] }) as unknown as ContextRule,
        });
        const authDigest = new Uint8Array(32).fill(5);
        const out = await cosign({
            authDigest,
            contractId: CONTRACT,
            contextRuleIds: [0],
            assertion: {
                clientExtensionResults: { prf: { results: { first: prf.buffer.slice(0) } } },
            },
        } as never);
        expect(out).toHaveLength(1);
        expect(out[0].signer).toEqual(onChain);
        const sig = out[0].signature;
        expect(sig).toHaveLength(signerMod.SIG_DATA_LENGTH);
        const pk = sig.slice(0, publicKey.length);
        expect(pk).toEqual(publicKey);
        expect(ml_dsa65.verify(sig.slice(publicKey.length), authDigest, pk)).toBe(true);
    });
});
