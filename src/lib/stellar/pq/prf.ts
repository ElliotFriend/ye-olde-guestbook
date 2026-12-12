// WebAuthn PRF plumbing. withPrf wraps the passkey ceremony functions handed to
// the kit: every create asks for the PRF output over PRF_SALT, and a get asks
// only when the account needs it (some authenticators fail a get that carries
// prf.eval). User verification is always required. prfOutputFrom pulls the
// 32-byte result out of an assertion, copies it, and zeroes the original so the
// response no longer holds the secret. Providers that ignore PRF yield null,
// never an error.
import type { SmartAccountConfig } from 'smart-account-kit';
import { PRF_SALT } from './derive';

export type WebAuthnFns = NonNullable<SmartAccountConfig['webAuthn']>;

const PRF_OUTPUT_LENGTH = 32;

// simplewebauthn passes `extensions` to the browser untouched, so a Uint8Array
// salt is valid at runtime, but its JSON types do not declare `prf`. Keep the
// cast to this one helper.
function prfExtensions(existing: unknown): Record<string, unknown> {
    const base = (existing ?? {}) as Record<string, unknown>;
    return { ...base, prf: { eval: { first: PRF_SALT } } };
}

export function withPrf(
    base: WebAuthnFns,
    options: { requestPrfOnGet: () => Promise<boolean> },
): WebAuthnFns {
    return {
        startRegistration: (opts) => {
            const o = opts.optionsJSON;
            return base.startRegistration({
                ...opts,
                optionsJSON: {
                    ...o,
                    authenticatorSelection: {
                        ...o.authenticatorSelection,
                        userVerification: 'required',
                    },
                    extensions: prfExtensions(o.extensions),
                } as typeof o,
            });
        },
        startAuthentication: async (opts) => {
            const o = opts.optionsJSON;
            // If requestPrfOnGet throws, ask for PRF anyway so signing keeps working.
            // The kit reads rule 0 here and the cosigner reads it again after the
            // assertion. If another tab finishes setup in between, the cosigner
            // throws PrfUnavailableError and nothing is submitted; a retry works.
            const wantPrf = await options.requestPrfOnGet().catch(() => true);
            return base.startAuthentication({
                ...opts,
                optionsJSON: {
                    ...o,
                    userVerification: 'required',
                    ...(wantPrf ? { extensions: prfExtensions(o.extensions) } : {}),
                } as typeof o,
            });
        },
    };
}

/**
 * Read the PRF result of a registration. `enabled` is true when the provider
 * reports PRF support or already returned output. The caller owns `output`
 * and must zero it.
 */
export function registrationPrfFrom(response: { clientExtensionResults?: unknown }): {
    enabled: boolean;
    output: Uint8Array | null;
} {
    const prf = (
        response.clientExtensionResults as
            { prf?: { enabled?: unknown; results?: { first?: unknown } } } | undefined
    )?.prf;
    const enabled = prf?.enabled === true || prf?.results?.first != null;
    return { enabled, output: prfOutputFrom(response) };
}

export function prfOutputFrom(response: { clientExtensionResults?: unknown }): Uint8Array | null {
    const results = response.clientExtensionResults as
        { prf?: { results?: { first?: unknown } } } | undefined;
    const first = results?.prf?.results?.first;

    let view: Uint8Array;
    if (first instanceof ArrayBuffer) {
        view = new Uint8Array(first);
    } else if (ArrayBuffer.isView(first)) {
        view = new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
    } else {
        return null;
    }
    if (view.byteLength !== PRF_OUTPUT_LENGTH) return null;

    const copy = new Uint8Array(view);
    view.fill(0);
    return copy;
}
