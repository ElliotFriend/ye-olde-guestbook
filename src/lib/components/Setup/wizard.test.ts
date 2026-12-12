import { describe, expect, it } from 'vitest';
import type { AccountState } from '#lib/stellar/pq/accountState.js';
import { PrfUnavailableError } from '#lib/stellar/pq/cosigner.js';
import { UnstablePrfError } from '#lib/stellar/pq/setup.js';
import {
    LOST_PHRASE_PLAN,
    checkConfirmation,
    deriveAfterSignup,
    hasInChain,
    matchesRecoveryRule,
    pickConfirmationIndexes,
    planFor,
    prfFailedAtStart,
    stepFits,
    withStartedFlag,
} from './wizard.js';

const PHRASE = Array.from({ length: 24 }, (_, i) => `word${i}`).join(' ');

const kd = (n: number) => new Uint8Array(34).fill(n);

describe('pickConfirmationIndexes', () => {
    it('returns 3 distinct, sorted indexes in range', () => {
        for (let run = 0; run < 200; run++) {
            const idx = pickConfirmationIndexes(3, 24);
            expect(idx).toHaveLength(3);
            expect(new Set(idx).size).toBe(3);
            expect([...idx].sort((a, b) => a - b)).toEqual(idx);
            for (const i of idx) {
                expect(Number.isInteger(i)).toBe(true);
                expect(i).toBeGreaterThanOrEqual(0);
                expect(i).toBeLessThan(24);
            }
        }
    });

    it('covers the whole range over many runs', () => {
        const seen = new Set<number>();
        for (let run = 0; run < 500; run++)
            pickConfirmationIndexes(3, 24).forEach((i) => seen.add(i));
        expect(seen.size).toBe(24);
    });

    it('rejects a count larger than the word count', () => {
        expect(() => pickConfirmationIndexes(5, 4)).toThrow(RangeError);
    });
});

describe('checkConfirmation', () => {
    it('accepts the right words', () => {
        expect(checkConfirmation(PHRASE, [0, 5, 23], ['word0', 'word5', 'word23'])).toBe(true);
    });

    it('tolerates case and surrounding whitespace', () => {
        expect(checkConfirmation(PHRASE, [1, 2, 3], ['  WORD1 ', 'Word2', '\tword3\n'])).toBe(true);
        expect(checkConfirmation(`  ${PHRASE.toUpperCase()}  `, [1], ['word1'])).toBe(true);
    });

    it('rejects a wrong word', () => {
        expect(checkConfirmation(PHRASE, [0, 5, 23], ['word0', 'word6', 'word23'])).toBe(false);
    });

    it('rejects an empty answer or a missing answer', () => {
        expect(checkConfirmation(PHRASE, [0, 1, 2], ['word0', '', 'word2'])).toBe(false);
        expect(checkConfirmation(PHRASE, [0, 1, 2], ['word0', 'word1'])).toBe(false);
    });

    it('rejects an index outside the phrase', () => {
        expect(checkConfirmation(PHRASE, [24], [''])).toBe(false);
    });
});

describe('planFor', () => {
    it('legacy passkey-only: five steps', () => {
        expect(planFor({ kind: 'passkey-only', code: 'legacy' })).toEqual([
            'derive',
            'code',
            'phrase',
            'recovery',
            'signer',
        ]);
    });

    it('current passkey-only: four steps', () => {
        expect(planFor({ kind: 'passkey-only', code: 'current' })).toEqual([
            'derive',
            'phrase',
            'recovery',
            'signer',
        ]);
    });

    it('recovery-added: derive, enter the phrase, signer', () => {
        expect(
            planFor({ kind: 'recovery-added', recoveryRuleId: 1, recoveryKeyData: kd(1) }),
        ).toEqual(['derive', 'enter-phrase', 'signer']);
    });

    it('signer without recovery: phrase, then the dual-signed repair', () => {
        expect(
            planFor({
                kind: 'needs-repair',
                problem: 'signer-without-recovery',
                signingKeyData: kd(2),
            }),
        ).toEqual(['phrase', 'repair-recovery']);
    });

    it('multiple recovery rules: keep one, then the signer if there is none', () => {
        const rules = [
            { id: 1, keyData: kd(1) },
            { id: 2, keyData: kd(2) },
        ];
        expect(
            planFor({
                kind: 'needs-repair',
                problem: 'multiple-recovery-rules',
                recoveryRules: rules,
                signingKeyData: kd(3),
            }),
        ).toEqual(['keep-recovery']);
        expect(
            planFor({
                kind: 'needs-repair',
                problem: 'multiple-recovery-rules',
                recoveryRules: rules,
                signingKeyData: null,
            }),
        ).toEqual(['keep-recovery', 'derive', 'signer']);
    });

    it('nothing to do for protected or unrecognized', () => {
        expect(
            planFor({
                kind: 'protected',
                recoveryRuleId: 1,
                recoveryKeyData: kd(1),
                signingKeyData: kd(2),
            }),
        ).toBeNull();
        expect(planFor({ kind: 'unrecognized', reason: 'x' })).toBeNull();
    });

    it('lost phrase plan removes the rule before showing a new phrase', () => {
        expect(LOST_PHRASE_PLAN).toEqual([
            'derive',
            'remove-recovery',
            'phrase',
            'recovery',
            'signer',
        ]);
    });
});

describe('stepFits', () => {
    const legacy: AccountState = { kind: 'passkey-only', code: 'legacy' };
    const current: AccountState = { kind: 'passkey-only', code: 'current' };
    const added: AccountState = {
        kind: 'recovery-added',
        recoveryRuleId: 1,
        recoveryKeyData: kd(1),
    };

    it('matches each step to the state it starts from', () => {
        expect(stepFits('code', legacy)).toBe(true);
        expect(stepFits('phrase', current)).toBe(true);
        expect(stepFits('phrase', legacy)).toBe(false);
        expect(stepFits('recovery', current)).toBe(true);
        expect(stepFits('recovery', added)).toBe(false);
        expect(stepFits('signer', added)).toBe(true);
        expect(stepFits('signer', current)).toBe(false);
        expect(stepFits('enter-phrase', added)).toBe(true);
        expect(stepFits('remove-recovery', added)).toBe(true);
        expect(stepFits('derive', legacy)).toBe(true);
        expect(
            stepFits('repair-recovery', {
                kind: 'needs-repair',
                problem: 'signer-without-recovery',
                signingKeyData: kd(2),
            }),
        ).toBe(true);
    });
});

describe('matchesRecoveryRule', () => {
    it('compares with the recovery rule, or any of several', () => {
        const added: AccountState = {
            kind: 'recovery-added',
            recoveryRuleId: 1,
            recoveryKeyData: kd(1),
        };
        expect(matchesRecoveryRule(added, kd(1))).toBe(true);
        expect(matchesRecoveryRule(added, kd(2))).toBe(false);
        const multiple: AccountState = {
            kind: 'needs-repair',
            problem: 'multiple-recovery-rules',
            recoveryRules: [
                { id: 1, keyData: kd(1) },
                { id: 2, keyData: kd(2) },
            ],
            signingKeyData: null,
        };
        expect(matchesRecoveryRule(multiple, kd(2))).toBe(true);
        expect(matchesRecoveryRule(multiple, kd(3))).toBe(false);
        expect(matchesRecoveryRule({ kind: 'passkey-only', code: 'current' }, kd(1))).toBe(false);
        expect(matchesRecoveryRule(null, kd(1))).toBe(false);
    });
});

describe('hasInChain', () => {
    class Marker extends Error {}

    it('finds an error class anywhere in the cause chain', () => {
        const err = new Error('outer', { cause: new Error('mid', { cause: new Marker('x') }) });
        expect(hasInChain(err, Marker)).toBe(true);
        expect(hasInChain(new Marker('x'), Marker)).toBe(true);
    });

    it('is false when absent, and survives a cycle', () => {
        const a = new Error('a') as Error & { cause?: unknown };
        const b = new Error('b', { cause: a });
        a.cause = b;
        expect(hasInChain(a, Marker)).toBe(false);
        expect(hasInChain('not an error', Marker)).toBe(false);
    });
});

describe('prfFailedAtStart', () => {
    const upgrade = planFor({ kind: 'passkey-only', code: 'current' });
    const legacy = planFor({ kind: 'passkey-only', code: 'legacy' });

    it('is true when Derive, as the first step, finds PRF missing or unstable', () => {
        expect(prfFailedAtStart(upgrade, 0, new PrfUnavailableError())).toBe(true);
        expect(prfFailedAtStart(legacy, 0, new UnstablePrfError())).toBe(true);
        const wrapped = new Error('step failed', { cause: new UnstablePrfError() });
        expect(prfFailedAtStart(upgrade, 0, wrapped)).toBe(true);
    });

    it('is false for other errors, or when Derive is not the first step', () => {
        expect(prfFailedAtStart(upgrade, 0, new Error('dismissed'))).toBe(false);
        expect(prfFailedAtStart(upgrade, 1, new PrfUnavailableError())).toBe(false);
        expect(
            prfFailedAtStart(['keep-recovery', 'derive', 'signer'], 1, new UnstablePrfError()),
        ).toBe(false);
        expect(prfFailedAtStart(null, 0, new PrfUnavailableError())).toBe(false);
    });
});

describe('withStartedFlag', () => {
    const dismissed = () =>
        new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');

    it('leaves no started flag when Derive, at index 0, is dismissed or refused', async () => {
        const plan = planFor({ kind: 'passkey-only', code: 'current' })!;
        let marked = 0;
        await expect(
            withStartedFlag(
                plan[0],
                () => marked++,
                () => Promise.reject(dismissed()),
            ),
        ).rejects.toThrow(DOMException);
        expect(marked).toBe(0);
    });

    it('marks setup started once Derive succeeds, before the first submit', async () => {
        const plan = planFor({ kind: 'passkey-only', code: 'legacy' })!;
        const events: string[] = [];
        const mark = () => events.push('mark');
        await withStartedFlag(plan[0], mark, async () => {
            events.push('derive');
            return null;
        });
        expect(events).toEqual(['derive', 'mark']);
        await withStartedFlag(plan[1], mark, async () => {
            events.push('submit');
            return null;
        });
        expect(events).toEqual(['derive', 'mark', 'mark', 'submit']);
    });

    it('marks before every submitting step, even one that then fails', async () => {
        const submitting = [
            'code',
            'recovery',
            'signer',
            'remove-recovery',
            'repair-recovery',
            'keep-recovery',
        ] as const;
        for (const step of submitting) {
            const events: string[] = [];
            await expect(
                withStartedFlag(
                    step,
                    () => events.push('mark'),
                    () => {
                        events.push('submit');
                        return Promise.reject(new Error('send failed'));
                    },
                ),
            ).rejects.toThrow('send failed');
            expect(events, step).toEqual(['mark', 'submit']);
        }
    });

    it('never marks for a step that only shows or checks a phrase', async () => {
        let marked = 0;
        for (const step of ['phrase', 'enter-phrase'] as const) {
            await withStartedFlag(
                step,
                () => marked++,
                async () => null,
            );
        }
        expect(marked).toBe(0);
    });
});

describe('deriveAfterSignup', () => {
    const output = () => new Uint8Array(32).fill(7);
    const isZero = (bytes: Uint8Array) => bytes.every((b) => b === 0);

    it("derives with signup's output and zeroes it", async () => {
        const first = output();
        const calls: (Uint8Array | undefined)[] = [];
        const result = await deriveAfterSignup(async (f) => {
            calls.push(f);
            return 'key';
        }, first);
        expect(result).toBe('key');
        expect(calls).toEqual([first]);
        expect(isZero(first)).toBe(true);
    });

    it("falls back once to the two-ceremony Derive when create() and get() don't match", async () => {
        const first = output();
        const calls: (Uint8Array | undefined)[] = [];
        let zeroedBeforeFallback = false;
        const result = await deriveAfterSignup(async (f) => {
            calls.push(f);
            if (f) throw new UnstablePrfError();
            zeroedBeforeFallback = isZero(first);
            return 'key';
        }, first);
        expect(result).toBe('key');
        expect(calls).toEqual([first, undefined]);
        expect(zeroedBeforeFallback).toBe(true);
        expect(isZero(first)).toBe(true);
    });

    it('passes on a mismatch from the fallback itself', async () => {
        const first = output();
        let calls = 0;
        await expect(
            deriveAfterSignup(async () => {
                calls += 1;
                throw new UnstablePrfError();
            }, first),
        ).rejects.toBeInstanceOf(UnstablePrfError);
        expect(calls).toBe(2);
        expect(isZero(first)).toBe(true);
    });

    it('does not fall back on other errors', async () => {
        for (const err of [new PrfUnavailableError(), new Error('dismissed')]) {
            const first = output();
            let calls = 0;
            await expect(
                deriveAfterSignup(async () => {
                    calls += 1;
                    throw err;
                }, first),
            ).rejects.toBe(err);
            expect(calls).toBe(1);
            expect(isZero(first)).toBe(true);
        }
    });
});
