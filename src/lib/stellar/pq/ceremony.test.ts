import { describe, expect, it } from 'vitest';
import { PRF_SALT } from './derive';
import { runPrfCeremony } from './ceremony';
import type { WebAuthnFns } from './prf';

function fnsReturning(response: unknown) {
    const sent: { optionsJSON: Record<string, unknown> }[] = [];
    const fns = {
        startRegistration: async () => ({}) as never,
        startAuthentication: async (o: never) => {
            sent.push(o);
            return response as never;
        },
    } as unknown as WebAuthnFns;
    return { fns, sent };
}

describe('runPrfCeremony', () => {
    it('sends allowCredentials, UV required, and PRF_SALT', async () => {
        const { fns, sent } = fnsReturning({
            clientExtensionResults: { prf: { results: { first: new Uint8Array(32).fill(7) } } },
        });
        const out = await runPrfCeremony(fns, 'cred-id');
        expect(out).toEqual(new Uint8Array(32).fill(7));
        const o = sent[0].optionsJSON;
        expect(o.allowCredentials).toEqual([{ id: 'cred-id', type: 'public-key' }]);
        expect(o.userVerification).toBe('required');
        expect(o.extensions).toEqual({ prf: { eval: { first: PRF_SALT } } });
        expect(o.timeout).toBe(60000);
        expect(o.rpId).toBeUndefined();
        expect(o.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('returns null when the provider returns no prf', async () => {
        const { fns } = fnsReturning({ clientExtensionResults: {} });
        expect(await runPrfCeremony(fns, 'cred-id')).toBeNull();
    });
});
