import { describe, expect, it } from 'vitest';
import { PRF_SALT } from './derive';
import { prfOutputFrom, registrationPrfFrom, withPrf, type WebAuthnFns } from './prf';

type Sent = {
    useAutoRegister?: boolean;
    optionsJSON: {
        challenge?: string;
        rp?: unknown;
        allowCredentials?: unknown;
        userVerification?: string;
        authenticatorSelection?: unknown;
        extensions: { credProps?: boolean; prf: { eval: { first: Uint8Array } } };
    };
};

function recordingBase() {
    const calls: { reg: unknown[]; auth: unknown[] } = { reg: [], auth: [] };
    const base = {
        startRegistration: async (o: unknown) => {
            calls.reg.push(o);
            return {} as never;
        },
        startAuthentication: async (o: unknown) => {
            calls.auth.push(o);
            return {} as never;
        },
    } as unknown as WebAuthnFns;
    return { base, calls };
}

const on = { requestPrfOnGet: async () => true };

describe('withPrf', () => {
    it('registration adds the PRF salt and requires UV, keeping other options', async () => {
        const { base, calls } = recordingBase();
        const optionsJSON = {
            challenge: 'abc',
            rp: { name: 'x' },
            authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
        };
        await withPrf(base, on).startRegistration({ optionsJSON, useAutoRegister: true } as never);
        const sent = calls.reg[0] as Sent;
        expect(sent.useAutoRegister).toBe(true);
        expect(sent.optionsJSON.challenge).toBe('abc');
        expect(sent.optionsJSON.rp).toEqual({ name: 'x' });
        expect(sent.optionsJSON.authenticatorSelection).toEqual({
            residentKey: 'required',
            userVerification: 'required',
        });
        expect(sent.optionsJSON.extensions.prf.eval.first).toEqual(PRF_SALT);
        expect(optionsJSON.authenticatorSelection.userVerification).toBe('preferred');
        expect((optionsJSON as Record<string, unknown>).extensions).toBeUndefined();
    });

    it('authentication adds the PRF salt and requires UV, keeping allowCredentials and challenge', async () => {
        const { base, calls } = recordingBase();
        const optionsJSON = {
            challenge: 'abc',
            allowCredentials: [{ id: 'cred', type: 'public-key' }],
            userVerification: 'discouraged',
        };
        await withPrf(base, on).startAuthentication({ optionsJSON } as never);
        const sent = (calls.auth[0] as Sent).optionsJSON;
        expect(sent.challenge).toBe('abc');
        expect(sent.allowCredentials).toEqual([{ id: 'cred', type: 'public-key' }]);
        expect(sent.userVerification).toBe('required');
        expect(sent.extensions.prf.eval.first).toEqual(PRF_SALT);
        expect(optionsJSON.userVerification).toBe('discouraged');
    });

    it('existing extensions are kept', async () => {
        const { base, calls } = recordingBase();
        await withPrf(base, on).startAuthentication({
            optionsJSON: { challenge: 'c', extensions: { credProps: true } },
        } as never);
        const ext = (calls.auth[0] as Sent).optionsJSON.extensions;
        expect(ext.credProps).toBe(true);
        expect(ext.prf.eval.first).toEqual(PRF_SALT);
    });
});

describe('withPrf requestPrfOnGet', () => {
    const optionsJSON = () => ({ challenge: 'c', userVerification: 'discouraged' });
    const authSent = async (requestPrfOnGet: () => Promise<boolean>) => {
        const { base, calls } = recordingBase();
        await withPrf(base, { requestPrfOnGet }).startAuthentication({
            optionsJSON: optionsJSON(),
        } as never);
        return (calls.auth[0] as Sent).optionsJSON;
    };

    it('startAuthentication omits prf when requestPrfOnGet is false', async () => {
        const sent = await authSent(async () => false);
        expect(sent.extensions).toBeUndefined();
    });

    it('startAuthentication adds prf when requestPrfOnGet is true', async () => {
        const sent = await authSent(async () => true);
        expect(sent.extensions.prf.eval.first).toEqual(PRF_SALT);
    });

    it('startAuthentication adds prf when requestPrfOnGet throws', async () => {
        const sent = await authSent(async () => {
            throw new Error('rpc down');
        });
        expect(sent.extensions.prf.eval.first).toEqual(PRF_SALT);
    });

    it('startAuthentication always requires user verification', async () => {
        expect((await authSent(async () => false)).userVerification).toBe('required');
        expect((await authSent(async () => true)).userVerification).toBe('required');
    });
});

describe('registrationPrfFrom', () => {
    it('returns enabled and a copy of the output, and zeroes the response', () => {
        const buf = new Uint8Array(32).fill(9).buffer;
        const r = registrationPrfFrom({
            clientExtensionResults: { prf: { enabled: true, results: { first: buf } } },
        });
        expect(r.enabled).toBe(true);
        expect(r.output).toEqual(new Uint8Array(32).fill(9));
        expect(new Uint8Array(buf)).toEqual(new Uint8Array(32));
    });

    it('returns enabled with null output when only prf.enabled is set', () => {
        expect(registrationPrfFrom({ clientExtensionResults: { prf: { enabled: true } } })).toEqual(
            {
                enabled: true,
                output: null,
            },
        );
    });

    it('returns not enabled when prf is absent', () => {
        expect(registrationPrfFrom({})).toEqual({ enabled: false, output: null });
        expect(registrationPrfFrom({ clientExtensionResults: {} })).toEqual({
            enabled: false,
            output: null,
        });
    });
});

describe('prfOutputFrom', () => {
    const resp = (first: unknown) => ({ clientExtensionResults: { prf: { results: { first } } } });

    it('returns a copy of a 32-byte result and zeroes the original', () => {
        const buf = new Uint8Array(32).fill(5).buffer;
        const r = resp(buf);
        const out = prfOutputFrom(r);
        expect(out).toEqual(new Uint8Array(32).fill(5));
        expect(new Uint8Array(buf)).toEqual(new Uint8Array(32));
    });

    it('accepts a typed-array view', () => {
        const view = new Uint8Array(32).fill(3);
        expect(prfOutputFrom(resp(view))).toEqual(new Uint8Array(32).fill(3));
        expect(view).toEqual(new Uint8Array(32));
    });

    it('returns null when prf is absent, enabled is false without results, or the result is not 32 bytes', () => {
        expect(prfOutputFrom({})).toBeNull();
        expect(prfOutputFrom({ clientExtensionResults: {} })).toBeNull();
        expect(prfOutputFrom({ clientExtensionResults: { prf: { enabled: false } } })).toBeNull();
        expect(prfOutputFrom(resp(new ArrayBuffer(16)))).toBeNull();
        expect(prfOutputFrom(resp('nope'))).toBeNull();
    });
});
