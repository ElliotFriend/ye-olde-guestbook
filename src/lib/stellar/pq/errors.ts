import { MlDsaKeyMismatchError, MlDsaVerifierMismatchError, PrfUnavailableError } from './cosigner';

/**
 * Turn one of our post-quantum signing errors into something we can show a
 * user.
 *
 * The kit never throws signing errors: it returns `{ success: false, error }`
 * with our error wrapped as the `cause` of a `SmartAccountError`, so this walks
 * the cause chain.
 *
 * @param err - The error a signing call produced
 * @returns A toast title and description, or `null` if none of our errors
 * is anywhere in the chain and the caller should use its own generic message
 */
export function describeSigningError(err: unknown): { title: string; description: string } | null {
    const seen = new Set<unknown>();
    let current: unknown = err;

    while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);

        if (current instanceof MlDsaKeyMismatchError) {
            return {
                title: 'Passkey changed',
                description:
                    "This passkey no longer produces your account's post-quantum key, so nothing was submitted. Use the passkey you signed up with. Account recovery isn't in the app yet.",
            };
        }

        if (current instanceof MlDsaVerifierMismatchError) {
            return {
                title: 'Unsupported account',
                description:
                    "This account's post-quantum key is checked by a verifier this app doesn't use, so nothing was submitted. Use the app the account was set up with.",
            };
        }

        if (current instanceof PrfUnavailableError) {
            return {
                title: 'Passkey not supported',
                description:
                    "This passkey didn't return the secret your account's post-quantum key is derived from, so nothing was submitted. Try a different passkey provider or device.",
            };
        }

        current = (current as { cause?: unknown }).cause;
    }

    return null;
}

const DISMISSAL_NAMES = ['NotAllowedError', 'AbortError'];

/**
 * Figure out if an error is simply the user dismissing the passkey prompt.
 * This can present itself in a few different ways depending on the browser, and
 * setup errors nest the `NotAllowedError` several levels deep, so this walks
 * the whole `cause` chain (with a cycle guard).
 *
 * @param err - Any thrown value
 * @returns True if the error or any of its causes is a prompt dismissal
 */
export function isPasskeyDismissal(err: unknown): boolean {
    const seen = new Set<unknown>();
    let current: unknown = err;

    while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);
        const name = (current as { name?: unknown }).name;
        if (typeof name === 'string' && DISMISSAL_NAMES.includes(name)) {
            return true;
        }
        current = (current as { cause?: unknown }).cause;
    }

    return false;
}
