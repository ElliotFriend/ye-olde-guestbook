import { afterEach, describe, expect, it, vi } from 'vitest';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import type { ContextRule, ContractSigner, CosignAuthEntryInput } from 'smart-account-kit';
import { StrKey } from '@stellar/stellar-sdk';
import { deriveSigningSeed } from './derive';
import { MlDsaSigner } from './mldsaSigner';
import {
    MlDsaKeyMismatchError,
    MlDsaVerifierMismatchError,
    PrfUnavailableError,
    createMlDsaCosigner,
} from './cosigner';

const VERIFIER = 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK';
const OTHER_VERIFIER = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const contractId = (b: number) => StrKey.encodeContract(Buffer.alloc(32, b));
const CONTRACT = contractId(1);
const digest = new Uint8Array(32).fill(9);

const prfFilled = (b: number) => new Uint8Array(32).fill(b);

async function onChainSigner(prfByte: number, contract: string, verifier = VERIFIER) {
    const seed = await deriveSigningSeed(prfFilled(prfByte), contract);
    const s = MlDsaSigner.fromSeed(seed, verifier);
    s.dispose();
    return s.signer;
}

function rule(signers: ContractSigner[]): ContextRule {
    return { signers } as unknown as ContextRule;
}

function input(prfByte: number | null, contract = CONTRACT, ids = [0]): CosignAuthEntryInput {
    const clientExtensionResults =
        prfByte === null ? {} : { prf: { results: { first: prfFilled(prfByte).buffer } } };
    return {
        authDigest: digest,
        contractId: contract,
        contextRuleIds: ids,
        assertion: { clientExtensionResults } as unknown as CosignAuthEntryInput['assertion'],
    };
}

const p256: ContractSigner = {
    tag: 'External',
    values: [OTHER_VERIFIER, Buffer.alloc(65, 4)],
} as ContractSigner;

afterEach(() => vi.restoreAllMocks());

describe('createMlDsaCosigner', () => {
    it('returns no cosignatures when rules have no ML-DSA signer', async () => {
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () =>
                rule([p256, { tag: 'Delegated', values: [CONTRACT] } as ContractSigner]),
        });
        await expect(cosign(input(null))).resolves.toEqual([]);
    });

    it('zeroes the assertion PRF buffer on a passkey-only rule and still returns []', async () => {
        const buffer = prfFilled(0x33).buffer;
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([p256]),
        });
        const assertion = {
            clientExtensionResults: { prf: { results: { first: buffer } } },
        } as unknown as CosignAuthEntryInput['assertion'];
        await expect(
            cosign({ authDigest: digest, contractId: CONTRACT, contextRuleIds: [0], assertion }),
        ).resolves.toEqual([]);
        expect([...new Uint8Array(buffer)].every((b) => b === 0)).toBe(true);
    });

    it('throws MlDsaVerifierMismatchError for an ML-DSA signer on a different verifier', async () => {
        const foreign = await onChainSigner(0x11, CONTRACT, OTHER_VERIFIER);
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([p256, foreign]),
        });
        const buffer = prfFilled(0x33).buffer;
        const err = await cosign({
            ...input(null),
            assertion: {
                clientExtensionResults: { prf: { results: { first: buffer } } },
            } as unknown as CosignAuthEntryInput['assertion'],
        }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(MlDsaVerifierMismatchError);
        expect((err as Error).name).toBe('MlDsaVerifierMismatchError');
        expect([...new Uint8Array(buffer)].every((b) => b === 0)).toBe(true);
    });

    it('throws on a verifier mismatch even when the right verifier also has a key', async () => {
        const good = await onChainSigner(0x11, CONTRACT);
        const foreign = await onChainSigner(0x12, CONTRACT, OTHER_VERIFIER);
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([good, foreign]),
        });
        await expect(cosign(input(0x11))).rejects.toBeInstanceOf(MlDsaVerifierMismatchError);
    });

    it('does not treat a 65-byte key_data on another verifier as ML-DSA', async () => {
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([p256]),
        });
        await expect(cosign(input(null))).resolves.toEqual([]);
    });

    it('signs the digest when the derived key is on the rule', async () => {
        const onChain = await onChainSigner(0x11, CONTRACT);
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([p256, onChain]),
        });
        const out = await cosign(input(0x11));
        expect(out).toHaveLength(1);
        expect(out[0].signer).toEqual(onChain);
        const pkLength = ml_dsa65.lengths.publicKey!;
        const pk = out[0].signature.subarray(0, pkLength);
        const sig = out[0].signature.subarray(pkLength);
        expect(ml_dsa65.verify(sig, digest, pk)).toBe(true);
    });

    it('throws PrfUnavailableError when the rule needs ML-DSA and PRF is missing', async () => {
        const onChain = await onChainSigner(0x11, CONTRACT);
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([onChain]),
        });
        const err = await cosign(input(null)).catch((e) => e);
        expect(err).toBeInstanceOf(PrfUnavailableError);
        expect(err.name).toBe('PrfUnavailableError');
        expect(err.message).toBe(
            "This passkey didn't return the secret your account's post-quantum key is derived from.",
        );
    });

    it('throws MlDsaKeyMismatchError when the derived key is not on the rule', async () => {
        const onChain = await onChainSigner(0x11, CONTRACT);
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([onChain]),
        });
        const err = await cosign(input(0x22)).catch((e) => e);
        expect(err).toBeInstanceOf(MlDsaKeyMismatchError);
        expect(err.name).toBe('MlDsaKeyMismatchError');
        expect(err.message).toBe(
            "This passkey no longer produces your account's post-quantum key.",
        );
    });

    it('binds the key to the contract', async () => {
        const forOther = await onChainSigner(0x11, contractId(2));
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([forOther]),
        });
        await expect(cosign(input(0x11, CONTRACT))).rejects.toBeInstanceOf(MlDsaKeyMismatchError);
    });

    it('disposes the signer when the key does not match', async () => {
        const dispose = vi.spyOn(MlDsaSigner.prototype, 'dispose');
        const onChain = await onChainSigner(0x11, CONTRACT);
        dispose.mockClear();
        const cosign = createMlDsaCosigner({
            verifierAddress: VERIFIER,
            getContextRule: async () => rule([onChain]),
        });
        await expect(cosign(input(0x22))).rejects.toBeInstanceOf(MlDsaKeyMismatchError);
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('reads each rule once for repeated rule IDs', async () => {
        const getContextRule = vi.fn(async () => rule([p256]));
        const cosign = createMlDsaCosigner({ verifierAddress: VERIFIER, getContextRule });
        await cosign(input(null, CONTRACT, [0, 0, 0]));
        expect(getContextRule).toHaveBeenCalledTimes(1);
    });
});
