import { describe, expect, it } from 'vitest';
import type { AccountState } from '#lib/stellar/pq/accountState.js';
import {
    describeCode,
    describeState,
    isUnfinished,
    LEGACY_CODE_LABEL,
    PASSKEY_ONLY_DETAIL,
    truncateHash,
} from './labels.js';

const k = new Uint8Array(34);
const protectedState: AccountState = {
    kind: 'protected',
    recoveryRuleId: 1,
    recoveryKeyData: k,
    signingKeyData: k,
};
const recoveryAdded: AccountState = {
    kind: 'recovery-added',
    recoveryRuleId: 1,
    recoveryKeyData: k,
};
const passkeyOnly: AccountState = { kind: 'passkey-only', code: 'current' };

describe('describeState', () => {
    it('protected', () => {
        expect(describeState(protectedState)).toMatchObject({
            label: 'Post-quantum protected',
            tone: 'success',
        });
    });
    it('recovery-added', () => {
        expect(describeState(recoveryAdded).label).toBe('Setup unfinished');
    });
    it('passkey-only', () => {
        expect(describeState(passkeyOnly)).toEqual({
            label: 'Not post-quantum protected',
            tone: 'warning',
            details: [PASSKEY_ONLY_DETAIL],
        });
    });
    it('passkey-only with the setup flag', () => {
        expect(describeState(passkeyOnly, true).label).toBe('Setup unfinished');
    });
    it('needs-repair, one sentence per problem', () => {
        expect(
            describeState({
                kind: 'needs-repair',
                problem: 'signer-without-recovery',
                signingKeyData: k,
            }).details,
        ).toEqual(['Your post-quantum key has no recovery rule.']);
        const multi = describeState({
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules: [],
            signingKeyData: null,
        });
        expect(multi.label).toBe('Needs attention');
        expect(multi.details).toEqual(['This account has more than one recovery rule.']);
    });
    it('unrecognized carries the reason', () => {
        expect(describeState({ kind: 'unrecognized', reason: 'Because.' })).toEqual({
            label: 'Unrecognized account setup',
            tone: 'error',
            details: ['Because.'],
        });
    });
});

describe('describeCode', () => {
    it('names current, legacy, and unknown code', () => {
        expect(describeCode(passkeyOnly)).toBe('stellar-accounts v0.8.0');
        expect(describeCode({ kind: 'passkey-only', code: 'legacy' })).toBe(LEGACY_CODE_LABEL);
        expect(describeCode({ kind: 'unrecognized', reason: 'x' })).toBeNull();
    });
});

describe('isUnfinished', () => {
    it('matches the resume-on-login states', () => {
        expect(isUnfinished(recoveryAdded, false)).toBe(true);
        expect(isUnfinished(passkeyOnly, false)).toBe(false);
        expect(isUnfinished(passkeyOnly, true)).toBe(true);
        expect(isUnfinished(protectedState, true)).toBe(false);
        expect(isUnfinished({ kind: 'unrecognized', reason: 'x' }, true)).toBe(false);
    });
});

describe('truncateHash', () => {
    it('keeps both ends', () => {
        expect(
            truncateHash('c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'),
        ).toBe('c514d35e...1004b9e1');
    });
});
