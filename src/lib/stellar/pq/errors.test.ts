import { describe, expect, it } from 'vitest';
import { SmartAccountError, SmartAccountErrorCode, wrapError } from 'smart-account-kit';
import { MlDsaKeyMismatchError, MlDsaVerifierMismatchError, PrfUnavailableError } from './cosigner';
import { describeSigningError } from './errors';

describe('describeSigningError', () => {
    it('finds our errors inside a SmartAccountError cause', () => {
        const mismatch = describeSigningError(wrapError(new MlDsaKeyMismatchError()));
        expect(mismatch?.description).toMatch(/no longer produces/);

        const unavailable = describeSigningError(wrapError(new PrfUnavailableError()));
        expect(unavailable?.description).toMatch(/didn't return the secret/);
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
