// Pure helpers for the setup wizard: which steps a starting state needs,
// whether a state fits a step, and the recovery phrase confirmation check.
import { equalBytes } from '@noble/post-quantum/utils.js';
import type { AccountState } from '#lib/stellar/pq/accountState.js';
import { PrfUnavailableError } from '#lib/stellar/pq/cosigner.js';
import { UnstablePrfError } from '#lib/stellar/pq/setup.js';

export type StepId =
    /** Two PRF ceremonies that must agree; nothing is submitted. */
    | 'derive'
    /** Upgrade legacy account code. */
    | 'code'
    /** Show a new phrase and confirm three of its words. */
    | 'phrase'
    /** Add the scoped recovery rule. */
    | 'recovery'
    /** Add the ML-DSA signer to rule 0. */
    | 'signer'
    /** Type the phrase of an existing recovery rule. */
    | 'enter-phrase'
    /** Remove a recovery rule whose phrase the user doesn't have. */
    | 'remove-recovery'
    /** Add a recovery rule to an account whose signer has none (dual-signed). */
    | 'repair-recovery'
    /** Keep the recovery rule matching the user's phrase and remove the others. */
    | 'keep-recovery';

/** The steps for an account that has a recovery rule but whose phrase is lost. */
export const LOST_PHRASE_PLAN: readonly StepId[] = [
    'derive',
    'remove-recovery',
    'phrase',
    'recovery',
    'signer',
];

/** The steps setup takes from this state, or null when there is nothing to do. */
export function planFor(state: AccountState): StepId[] | null {
    switch (state.kind) {
        case 'passkey-only':
            return state.code === 'legacy'
                ? ['derive', 'code', 'phrase', 'recovery', 'signer']
                : ['derive', 'phrase', 'recovery', 'signer'];
        case 'recovery-added':
            return ['derive', 'enter-phrase', 'signer'];
        case 'needs-repair':
            if (state.problem === 'signer-without-recovery') return ['phrase', 'repair-recovery'];
            return state.signingKeyData ? ['keep-recovery'] : ['keep-recovery', 'derive', 'signer'];
        default:
            return null;
    }
}

/** Whether `state` is one `step` can start from. */
export function stepFits(step: StepId, state: AccountState): boolean {
    switch (step) {
        case 'derive':
            return true;
        case 'code':
            return state.kind === 'passkey-only';
        case 'phrase':
            return (
                (state.kind === 'passkey-only' && state.code === 'current') ||
                (state.kind === 'needs-repair' && state.problem === 'signer-without-recovery')
            );
        case 'recovery':
            return state.kind === 'passkey-only' && state.code === 'current';
        case 'signer':
        case 'enter-phrase':
        case 'remove-recovery':
            return state.kind === 'recovery-added';
        case 'repair-recovery':
            return state.kind === 'needs-repair' && state.problem === 'signer-without-recovery';
        case 'keep-recovery':
            return state.kind === 'needs-repair' && state.problem === 'multiple-recovery-rules';
    }
}

/** Whether `keyData` is the key of the account's recovery rule (or of one of several). */
export function matchesRecoveryRule(state: AccountState | null, keyData: Uint8Array): boolean {
    if (!state) return false;
    if (state.kind === 'recovery-added' || state.kind === 'protected') {
        return equalBytes(state.recoveryKeyData, keyData);
    }
    if (state.kind === 'needs-repair' && state.problem === 'multiple-recovery-rules') {
        return state.recoveryRules.some((r) => equalBytes(r.keyData, keyData));
    }
    return false;
}

/** `count` distinct word positions in [0, words), sorted, chosen with `crypto.getRandomValues`. */
export function pickConfirmationIndexes(count: number, words: number): number[] {
    if (count > words) throw new RangeError(`Can't pick ${count} of ${words} words.`);
    // Rejection sampling, so every position is equally likely.
    const limit = Math.floor(0x1_0000_0000 / words) * words;
    const picked = new Set<number>();
    const buf = new Uint32Array(1);
    while (picked.size < count) {
        crypto.getRandomValues(buf);
        if (buf[0] < limit) picked.add(buf[0] % words);
    }
    return [...picked].sort((a, b) => a - b);
}

/** Whether each answer is the phrase's word at the matching index (trimmed, any case). */
export function checkConfirmation(phrase: string, indexes: number[], answers: string[]): boolean {
    const words = phrase.trim().toLowerCase().split(/\s+/);
    if (answers.length !== indexes.length) return false;
    return indexes.every((index, i) => {
        const answer = answers[i].trim().toLowerCase();
        return answer !== '' && words[index] === answer;
    });
}

/**
 * Run one step's work and set the "setup started" flag (through `mark`) at the
 * point where leaving would leave setup unfinished. A step that submits marks
 * it before it submits, so a transaction that lands is never missed. Derive
 * submits nothing and marks it only once it succeeds: a passkey that fails or
 * refuses Derive can't finish setup, so nothing should nag about it. The
 * phrase steps submit nothing and never mark it.
 */
export async function withStartedFlag<T>(
    step: StepId,
    mark: () => void,
    work: () => Promise<T>,
): Promise<T> {
    const submits = step !== 'derive' && step !== 'phrase' && step !== 'enter-phrase';
    if (submits) mark();
    const result = await work();
    if (step === 'derive') mark();
    return result;
}

/**
 * Whether a step error means this passkey can't get setup anywhere: Derive, as
 * the plan's first step, found its PRF missing or unstable. Derive submits
 * nothing, so the account is as it was. A "setup started" flag left by an
 * earlier session should go, so the passkey isn't asked to finish setup it
 * can't finish.
 */
export function prfFailedAtStart(
    plan: readonly StepId[] | null,
    index: number,
    err: unknown,
): boolean {
    return (
        index === 0 &&
        plan?.[0] === 'derive' &&
        (hasInChain(err, PrfUnavailableError) || hasInChain(err, UnstablePrfError))
    );
}

/**
 * Derive with signup's PRF output as the first derivation. If create() and
 * get() gave different keys, that may be the provider treating the two
 * differently rather than an unstable PRF, so run the plain two-ceremony
 * Derive once before giving up. `first` is zeroed however this ends.
 */
export async function deriveAfterSignup<T>(
    derive: (first?: Uint8Array) => Promise<T>,
    first: Uint8Array,
): Promise<T> {
    try {
        return await derive(first);
    } catch (err: unknown) {
        if (!hasInChain(err, UnstablePrfError)) throw err;
        first.fill(0);
        return await derive();
    } finally {
        first.fill(0);
    }
}

/** Whether `err` or anything in its `cause` chain is an instance of `ctor` (cycle-safe). */
export function hasInChain(err: unknown, ctor: abstract new (...args: never[]) => Error): boolean {
    const seen = new Set<unknown>();
    let current: unknown = err;
    while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);
        if (current instanceof ctor) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}
