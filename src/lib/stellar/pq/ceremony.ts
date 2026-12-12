// A direct PRF ceremony: one passkey assertion whose only purpose is the PRF
// output, used by setup to derive the ML-DSA key. It calls the unwrapped
// startAuthentication. The challenge is never verified, since nothing is signed.
import { PRF_SALT } from './derive';
import { prfOutputFrom, type WebAuthnFns } from './prf';

function base64url(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Returns the 32-byte PRF output (caller zeroes it), or null if the provider gave none. */
export async function runPrfCeremony(
    fns: WebAuthnFns,
    credentialId: string,
): Promise<Uint8Array | null> {
    const challenge = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const optionsJSON = {
        challenge,
        allowCredentials: [{ id: credentialId, type: 'public-key' }],
        userVerification: 'required',
        extensions: { prf: { eval: { first: PRF_SALT } } },
        timeout: 60000,
    };
    // `as never`: simplewebauthn's JSON option types don't declare the `prf` extension.
    const response = await fns.startAuthentication({ optionsJSON: optionsJSON as never });
    return prfOutputFrom(response);
}
