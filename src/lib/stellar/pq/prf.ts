// WebAuthn PRF plumbing. withPrf wraps the passkey ceremony functions handed to
// the kit so every create and get asks for the PRF output over PRF_SALT with
// user verification required. prfOutputFrom pulls the 32-byte result out of an
// assertion, copies it, and zeroes the original so the response no longer
// holds the secret. Providers that ignore PRF yield null, never an error.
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

export function withPrf(base: WebAuthnFns): WebAuthnFns {
    return {
        startRegistration: (options) => {
            const o = options.optionsJSON;
            return base.startRegistration({
                ...options,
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
        startAuthentication: (options) => {
            const o = options.optionsJSON;
            return base.startAuthentication({
                ...options,
                optionsJSON: {
                    ...o,
                    userVerification: 'required',
                    extensions: prfExtensions(o.extensions),
                } as typeof o,
            });
        },
    };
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
