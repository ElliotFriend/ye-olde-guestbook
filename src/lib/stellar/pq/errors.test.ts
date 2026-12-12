import { describe, expect, it } from 'vitest';
import { SmartAccountError, SmartAccountErrorCode, wrapError } from 'smart-account-kit';
import { MlDsaKeyMismatchError, MlDsaVerifierMismatchError, PrfUnavailableError } from './cosigner';
import { describeSigningError, isPasskeyDismissal } from './errors';

describe('describeSigningError', () => {
    it('finds our errors inside a SmartAccountError cause', () => {
        const mismatch = describeSigningError(wrapError(new MlDsaKeyMismatchError()));
        expect(mismatch?.description).toMatch(/no longer produces/);

        const unavailable = describeSigningError(wrapError(new PrfUnavailableError()));
        expect(unavailable?.description).toMatch(/didn't return the secret/);
    });

    it('says account recovery is not in the app yet', () => {
        const description = describeSigningError(new MlDsaKeyMismatchError())?.description;
        expect(description).not.toContain('recover your account');
        expect(description).toContain("Account recovery isn't in the app yet");
    });

    it('describes a verifier mismatch, wrapped or not', () => {
        const wrapped = describeSigningError(wrapError(new MlDsaVerifierMismatchError()));
        expect(wrapped?.title).toBe('Unsupported account');
        expect(wrapped?.description).toMatch(/verifier this app doesn't use/);
        expect(describeSigningError(new MlDsaVerifierMismatchError())).not.toBeNull();
    });

    it('finds our errors when they are thrown unwrapped', () => {
        expect(describeSigningError(new MlDsaKeyMismatchError())).not.toBeNull();
    });

    it('returns null for unrelated errors', () => {
        const unrelated = new SmartAccountError(
            'nope',
            SmartAccountErrorCode.TRANSACTION_SIGNING_FAILED,
        );
        expect(describeSigningError(unrelated)).toBeNull();
        expect(describeSigningError(wrapError(new Error('boom')))).toBeNull();
        expect(describeSigningError('text')).toBeNull();
        expect(describeSigningError(null)).toBeNull();
    });
});

describe('isPasskeyDismissal', () => {
    const named = (name: string, cause?: unknown) =>
        Object.assign(new Error(name), { name, cause });

    it('recognizes the error itself and a direct cause', () => {
        expect(isPasskeyDismissal(named('NotAllowedError'))).toBe(true);
        expect(isPasskeyDismissal(named('AbortError'))).toBe(true);
        expect(isPasskeyDismissal(named('Wrapper', named('NotAllowedError')))).toBe(true);
    });

    it('walks a three-level cause chain', () => {
        const chain = named('A', named('B', named('NotAllowedError')));
        expect(isPasskeyDismissal(chain)).toBe(true);
    });

    it('survives a cause cycle', () => {
        const a = named('A');
        const b = named('B', a);
        a.cause = b;
        expect(isPasskeyDismissal(a)).toBe(false);
    });

    it('returns false for unrelated errors', () => {
        expect(isPasskeyDismissal(named('Error', named('TypeError')))).toBe(false);
        expect(isPasskeyDismissal(null)).toBe(false);
        expect(isPasskeyDismissal('text')).toBe(false);
    });
});
