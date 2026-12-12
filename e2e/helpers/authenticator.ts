// A Chrome DevTools Protocol virtual authenticator with PRF, plus a probe that
// checks it really returns PRF output, and a recorder for the extensions each
// navigator.credentials.get call asked for. Nothing here returns or logs PRF
// bytes: the probe reports lengths and booleans only.
import type { CDPSession, Page } from '@playwright/test';

export interface VirtualAuthenticator {
    cdp: CDPSession;
    authenticatorId: string;
}

export async function addVirtualAuthenticator(
    page: Page,
    { hasPrf = true }: { hasPrf?: boolean } = {},
): Promise<VirtualAuthenticator> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
            protocol: 'ctap2',
            ctap2Version: 'ctap2_1',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            hasPrf,
            automaticPresenceSimulation: true,
        },
    });
    return { cdp, authenticatorId };
}

/** Remove every credential the authenticator holds. */
export async function clearCredentials({ cdp, authenticatorId }: VirtualAuthenticator) {
    await cdp.send('WebAuthn.clearCredentials', { authenticatorId });
}

export interface PrfProbe {
    /** `prf.enabled` came back from create(). */
    createPrfEnabled: boolean;
    /** create() also returned PRF output (saves a prompt at signup). */
    createReturnedPrf: boolean;
    /** Byte length of the PRF output get() returned, or null for none. */
    getPrfLength: number | null;
}

/**
 * Create a throwaway credential with `prf`, then assert with it and `prf.eval`.
 * Run on a page at the app's origin, so the rpId matches. The caller should
 * clear the credential afterwards, so the app never picks it.
 */
export async function probePrf(page: Page): Promise<PrfProbe> {
    return page.evaluate(async () => {
        const salt = new TextEncoder().encode('e2e prf probe salt');
        const created = (await navigator.credentials.create({
            publicKey: {
                rp: { name: 'e2e probe' },
                user: {
                    id: crypto.getRandomValues(new Uint8Array(16)),
                    name: 'e2e-prf-probe',
                    displayName: 'e2e prf probe',
                },
                challenge: crypto.getRandomValues(new Uint8Array(32)),
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
                authenticatorSelection: {
                    residentKey: 'required',
                    userVerification: 'required',
                },
                extensions: { prf: { eval: { first: salt } } },
            },
        })) as PublicKeyCredential;
        const createPrf = created.getClientExtensionResults().prf;

        const asserted = (await navigator.credentials.get({
            publicKey: {
                challenge: crypto.getRandomValues(new Uint8Array(32)),
                allowCredentials: [{ type: 'public-key', id: created.rawId }],
                userVerification: 'required',
                extensions: { prf: { eval: { first: salt } } },
            },
        })) as PublicKeyCredential;
        const first = asserted.getClientExtensionResults().prf?.results?.first;
        const length = first
            ? first instanceof ArrayBuffer
                ? first.byteLength
                : (first as ArrayBufferView).byteLength
            : null;

        return {
            createPrfEnabled: createPrf?.enabled === true,
            createReturnedPrf: createPrf?.results?.first != null,
            getPrfLength: length,
        };
    });
}

declare global {
    interface Window {
        __e2eGetCalls?: { extensions: string[] }[];
    }
}

/**
 * Wrap navigator.credentials.get in every document the page loads, recording
 * only the names of the extensions each call asked for.
 */
export async function recordCredentialGets(page: Page) {
    await page.addInitScript(() => {
        const calls: { extensions: string[] }[] = [];
        window.__e2eGetCalls = calls;
        const original = navigator.credentials.get.bind(navigator.credentials);
        navigator.credentials.get = (options?: CredentialRequestOptions) => {
            calls.push({ extensions: Object.keys(options?.publicKey?.extensions ?? {}) });
            return original(options);
        };
    });
}

/** The extension names of every recorded get() in the current document. */
export async function credentialGets(page: Page): Promise<{ extensions: string[] }[]> {
    return page.evaluate(() => [...(window.__e2eGetCalls ?? [])]);
}
