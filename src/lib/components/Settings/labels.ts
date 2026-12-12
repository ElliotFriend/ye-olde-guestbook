import type { AccountState } from '#lib/stellar/pq/accountState.js';

export type Tone = 'success' | 'warning' | 'error' | 'surface';

export interface StateDescription {
    label: string;
    tone: Tone;
    /** One sentence per thing worth telling the user. */
    details: string[];
}

/** Under the badge for a current-code passkey-only account; the setup button stays. */
export const NO_PRF_FALLBACK_DETAIL =
    "Some passkeys can't produce the secret this app derives a post-quantum key from. This account works normally, protected by your passkey alone. You can try setting up post-quantum protection; if this passkey can't, nothing changes.";

export const PASSKEY_ONLY_DETAIL =
    'Your passkey alone controls this account. A quantum computer that can break P-256 could act as you.';

/**
 * The badge label, tone, and explanatory sentences for an account state.
 * `setupStarted` is whether this browser began the setup wizard for the
 * account; it turns an untouched passkey-only account into an unfinished one.
 */
export function describeState(state: AccountState, setupStarted = false): StateDescription {
    switch (state.kind) {
        case 'protected':
            return { label: 'Post-quantum protected', tone: 'success', details: [] };
        case 'recovery-added':
            return { label: 'Setup unfinished', tone: 'warning', details: [] };
        case 'passkey-only':
            return setupStarted
                ? { label: 'Setup unfinished', tone: 'warning', details: [PASSKEY_ONLY_DETAIL] }
                : {
                      label: 'Not post-quantum protected',
                      tone: 'warning',
                      details: [PASSKEY_ONLY_DETAIL],
                  };
        case 'needs-repair':
            return {
                label: 'Needs attention',
                tone: 'error',
                details:
                    state.problem === 'signer-without-recovery'
                        ? ['Your post-quantum key has no recovery rule.']
                        : ['This account has more than one recovery rule.'],
            };
        case 'unrecognized':
            return { label: 'Unrecognized account setup', tone: 'error', details: [state.reason] };
    }
}

export const CURRENT_CODE_LABEL = 'stellar-accounts v0.8.0';
export const LEGACY_CODE_LABEL = 'Legacy (predates advisory GHSA-jpg9-m7w4-c7wc)';

/** Account code line for the settings page, or null when it is not known. */
export function describeCode(state: AccountState): string | null {
    if (state.kind === 'unrecognized') return null;
    return state.kind === 'passkey-only' && state.code === 'legacy'
        ? LEGACY_CODE_LABEL
        : CURRENT_CODE_LABEL;
}

/** First and last characters of a hash, for display. */
export function truncateHash(hash: string, edge = 8): string {
    return hash.length <= edge * 2 + 1 ? hash : `${hash.slice(0, edge)}...${hash.slice(-edge)}`;
}

/** Whether the state is one the login toast nudges the user to finish. */
export function isUnfinished(state: AccountState, setupStarted: boolean): boolean {
    return (
        state.kind === 'recovery-added' ||
        state.kind === 'needs-repair' ||
        (state.kind === 'passkey-only' && setupStarted)
    );
}
