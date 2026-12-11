import { generateKeyPairSync, sign } from 'node:crypto';
import { Address, Networks, xdr } from '@stellar/stellar-sdk';
import { computeEntryAuthDigest } from 'smart-account-kit';
import { describe, expect, it, vi } from 'vitest';
import {
    getAddressCredentials,
    readAuthPayload,
    withUpdatedAddressCredentials,
} from 'smart-account-kit-internal/kit/auth-payload.js';
import { signAuthEntry } from 'smart-account-kit-internal/kit/webauthn-ops.js';

const CONTRACT_ID = 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK';
const GUESTBOOK_ID = 'CCY5D57KH2FVFTT2V4UDGPIW6W62ALEPFD4IL364YT2UJPGEVTYCWF2Z';
const VERIFIER_ID = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const PASSPHRASE = Networks.TESTNET;
const EXPIRATION = 123456;
const CONTEXT_RULE_IDS = [0];
const CREDENTIAL_ID = Buffer.from('test-credential').toString('base64url');

const passkeySigner = {
    tag: 'External' as const,
    values: [VERIFIER_ID, Buffer.alloc(65, 1)] as const,
};
const cosigner = {
    tag: 'External' as const,
    values: [GUESTBOOK_ID, Buffer.alloc(34, 2)] as const,
};

function buildEntry(): xdr.SorobanAuthorizationEntry {
    return new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
            new xdr.SorobanAddressCredentials({
                address: new Address(CONTRACT_ID).toScAddress(),
                nonce: xdr.Int64.fromString('42'),
                signatureExpirationLedger: 0,
                signature: xdr.ScVal.scvVoid(),
            }),
        ),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                new xdr.InvokeContractArgs({
                    contractAddress: new Address(GUESTBOOK_ID).toScAddress(),
                    functionName: 'write_message',
                    args: [],
                }),
            ),
            subInvocations: [],
        }),
    });
}

function fakeAssertion(challenge: string) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const signature = sign('sha256', Buffer.from(challenge, 'utf8'), {
        key: privateKey,
        dsaEncoding: 'der',
    });
    return {
        id: CREDENTIAL_ID,
        rawId: CREDENTIAL_ID,
        type: 'public-key' as const,
        clientExtensionResults: {},
        response: {
            authenticatorData: Buffer.alloc(37, 3).toString('base64url'),
            clientDataJSON: Buffer.from('{"type":"webauthn.get"}').toString('base64url'),
            signature: signature.toString('base64url'),
        },
    };
}

function setup(cosignAuthEntry?: (input: unknown) => Promise<unknown>) {
    const entry = buildEntry();
    const assertions: ReturnType<typeof fakeAssertion>[] = [];
    const deps = {
        rpId: 'localhost',
        rpName: 'test',
        networkPassphrase: PASSPHRASE,
        webAuthn: {
            startRegistration: vi.fn(),
            startAuthentication: vi.fn(
                async ({ optionsJSON }: { optionsJSON: { challenge: string } }) => {
                    const assertion = fakeAssertion(optionsJSON.challenge);
                    assertions.push(assertion);
                    return assertion;
                },
            ),
        },
        storage: { update: vi.fn(async () => {}) },
        calculateExpiration: vi.fn(async () => EXPIRATION),
        getCredentialId: () => CREDENTIAL_ID,
        requireWallet: () => ({ wallet: {}, contractId: CONTRACT_ID }),
        cosignAuthEntry,
    };
    const run = () =>
        signAuthEntry(deps, entry, {
            expiration: EXPIRATION,
            contextRuleIds: CONTEXT_RULE_IDS,
            signer: passkeySigner,
            authDigestScheme: 'preimage-v1',
        }) as Promise<xdr.SorobanAuthorizationEntry>;
    return { entry, deps, run, assertions };
}

function decodePayload(signed: xdr.SorobanAuthorizationEntry) {
    return readAuthPayload(getAddressCredentials(signed.credentials).signature);
}

describe('smart-account-kit cosignAuthEntry patch', () => {
    it('calls cosignAuthEntry once with the digest the passkey signed', async () => {
        const hook = vi.fn(async () => []);
        const { entry, run, assertions } = setup(hook);
        await run();
        const withExpiration = withUpdatedAddressCredentials(entry, {
            signatureExpirationLedger: EXPIRATION,
        });
        const { authDigest } = computeEntryAuthDigest(
            PASSPHRASE,
            withExpiration,
            EXPIRATION,
            CONTEXT_RULE_IDS,
            'preimage-v1',
        );
        expect(hook).toHaveBeenCalledTimes(1);
        const input = (hook.mock.calls as unknown as Record<string, unknown>[][])[0][0];
        expect(Buffer.from(input.authDigest as Uint8Array).equals(Buffer.from(authDigest))).toBe(
            true,
        );
        expect(input.contractId).toBe(CONTRACT_ID);
        expect(input.contextRuleIds).toEqual(CONTEXT_RULE_IDS);
        expect(input.assertion).toBe(assertions[0]);
    });

    it('adds every cosigned signature to the auth payload alongside the passkey', async () => {
        const second = {
            tag: 'External' as const,
            values: [GUESTBOOK_ID, Buffer.alloc(34, 4)] as const,
        };
        const sigA = new Uint8Array([9, 9]);
        const sigB = new Uint8Array([8]);
        const { run } = setup(async () => [
            { signer: cosigner, signature: sigA },
            { signer: second, signature: sigB },
        ]);
        const payload = decodePayload(await run());
        expect(payload.signers.size).toBe(3);
        const sigFor = (fill: number) => {
            const entry = [...payload.signers.entries()].find(
                ([k]: [{ values: readonly unknown[] }, unknown]) =>
                    Buffer.from(k.values[1] as Uint8Array).equals(Buffer.alloc(34, fill)),
            );
            return Buffer.from(entry![1] as Uint8Array);
        };
        expect(sigFor(2).equals(Buffer.from(sigA))).toBe(true);
        expect(sigFor(4).equals(Buffer.from(sigB))).toBe(true);
        const keys = [...payload.signers.keys()].map((s: { values: readonly unknown[] }) =>
            Buffer.from(s.values[1] as Uint8Array).toString('hex'),
        );
        expect(keys).toContain(Buffer.alloc(65, 1).toString('hex'));
        expect(keys).toContain(Buffer.alloc(34, 2).toString('hex'));
        expect(keys).toContain(Buffer.alloc(34, 4).toString('hex'));
        expect(payload.context_rule_ids).toEqual(CONTEXT_RULE_IDS);
    });

    it('without the hook the payload holds only the passkey signature', async () => {
        const { run } = setup(undefined);
        const payload = decodePayload(await run());
        expect(payload.signers.size).toBe(1);
        const [key] = [...payload.signers.keys()] as (typeof passkeySigner)[];
        expect(Buffer.from(key.values[1] as Uint8Array).toString('hex')).toBe(
            Buffer.alloc(65, 1).toString('hex'),
        );
    });

    it('a throwing hook rejects signAuthEntry with the same error', async () => {
        const error = new Error('prf unavailable');
        const { run, deps } = setup(async () => {
            throw error;
        });
        await expect(run()).rejects.toBe(error);
        expect(deps.storage.update).not.toHaveBeenCalled();
    });
});
