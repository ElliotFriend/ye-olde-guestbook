import { describe, expect, it, vi } from 'vitest';
import { hash } from '@stellar/stellar-sdk';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import type { ContractSigner } from 'smart-account-kit';
import {
    KEY_DATA_LENGTH,
    LAYOUT_V1,
    MlDsaSigner,
    PARAM_ML_DSA_65,
    SIG_DATA_LENGTH,
    isGuestbookMlDsaSigner,
    keyDataFor,
} from './mldsaSigner';

// The real ml_dsa65 object is frozen, so it cannot be spied on. Wrap keygen
// with the real implementation and record each returned secret key, so the
// dispose test can look at the very bytes the signer holds.
const recorded = vi.hoisted(() => ({ secretKeys: [] as Uint8Array[], failHash: false }));
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
    return {
        ...actual,
        hash: (data: Uint8Array | string) => {
            if (recorded.failHash) throw new Error('hash failed');
            return actual.hash(data);
        },
    };
});
vi.mock('@noble/post-quantum/ml-dsa.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@noble/post-quantum/ml-dsa.js')>();
    return {
        ...actual,
        ml_dsa65: {
            ...actual.ml_dsa65,
            keygen: (seed?: Uint8Array) => {
                const pair = actual.ml_dsa65.keygen(seed);
                recorded.secretKeys.push(pair.secretKey);
                return pair;
            },
        },
    };
});

const VERIFIER = 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK';
const OTHER = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const seed = () => new Uint8Array(32).fill(7);
const digest = new Uint8Array(32).fill(9);

describe('MlDsaSigner', () => {
    it('keyDataFor is sha256(pk) then 0x01 0x41', () => {
        const { publicKey } = ml_dsa65.keygen(seed());
        const kd = keyDataFor(publicKey);
        expect(kd.length).toBe(KEY_DATA_LENGTH);
        expect(kd.subarray(0, 32)).toEqual(hash(publicKey));
        expect(kd[32]).toBe(LAYOUT_V1);
        expect(kd[33]).toBe(PARAM_ML_DSA_65);
    });

    it('signAuthDigest returns pk || signature that ml_dsa65.verify accepts with no context', () => {
        const s = MlDsaSigner.fromSeed(seed(), VERIFIER);
        const out = s.signAuthDigest(digest);
        expect(out.length).toBe(SIG_DATA_LENGTH);
        const pk = out.subarray(0, s.publicKey.length);
        const sig = out.subarray(s.publicKey.length);
        expect(pk).toEqual(s.publicKey);
        expect(ml_dsa65.verify(sig, digest, pk)).toBe(true);
    });

    it('signing the same digest twice gives different signatures', () => {
        const s = MlDsaSigner.fromSeed(seed(), VERIFIER);
        expect(s.signAuthDigest(digest)).not.toEqual(s.signAuthDigest(digest));
    });

    it('fromSeed is deterministic for the same seed', () => {
        const a = MlDsaSigner.fromSeed(seed(), VERIFIER);
        const b = MlDsaSigner.fromSeed(seed(), VERIFIER);
        expect(a.publicKey).toEqual(b.publicKey);
        expect(a.keyData).toEqual(b.keyData);
        expect(a.signer).toEqual({ tag: 'External', values: [VERIFIER, a.keyData] });
    });

    it('isGuestbookMlDsaSigner accepts our layout and rejects another verifier, a Delegated signer, a 33-byte key, and param 0x57', () => {
        const s = MlDsaSigner.fromSeed(seed(), VERIFIER);
        expect(isGuestbookMlDsaSigner(s.signer, VERIFIER)).toBe(true);
        expect(isGuestbookMlDsaSigner(s.signer, OTHER)).toBe(false);
        const delegated = { tag: 'Delegated', values: [OTHER] } as ContractSigner;
        expect(isGuestbookMlDsaSigner(delegated, VERIFIER)).toBe(false);
        const short = {
            tag: 'External',
            values: [VERIFIER, s.keyData.subarray(0, 33)],
        } as ContractSigner;
        expect(isGuestbookMlDsaSigner(short, VERIFIER)).toBe(false);
        const badParam = Uint8Array.from(s.keyData);
        badParam[33] = 0x57;
        const wrong = { tag: 'External', values: [VERIFIER, badParam] } as ContractSigner;
        expect(isGuestbookMlDsaSigner(wrong, VERIFIER)).toBe(false);
    });

    it('dispose zeros the secret key and blocks signing', () => {
        const s = MlDsaSigner.fromSeed(seed(), VERIFIER);
        const secretKey = recorded.secretKeys.at(-1)!;
        expect(secretKey.some((b) => b !== 0)).toBe(true);
        s.dispose();
        expect(secretKey.every((b) => b === 0)).toBe(true);
        expect(() => s.signAuthDigest(digest)).toThrow(/disposed/);
    });

    it('fromSeed zeroes the secret key when construction throws', () => {
        recorded.failHash = true;
        try {
            expect(() => MlDsaSigner.fromSeed(seed(), VERIFIER)).toThrow(/hash failed/);
        } finally {
            recorded.failHash = false;
        }
        const secretKey = recorded.secretKeys.at(-1)!;
        expect(secretKey.every((b) => b === 0)).toBe(true);
    });
});
