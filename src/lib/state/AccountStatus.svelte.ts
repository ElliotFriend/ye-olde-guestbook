import type { ContextRule } from 'smart-account-kit';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { account, accountContext } from '#lib/stellar/smartAccountClient.js';
import { rpc } from '#lib/stellar/rpc.js';
import {
    classifyAccount,
    readAccountWasmHash,
    readAllRules,
    type AccountState,
} from '#lib/stellar/pq/accountState.js';
import { isUnfinished } from '#lib/components/Settings/labels.js';
import { toaster } from '#lib/toaster.js';

// The setup wizard sets this flag when the user starts, and clears it once the
// account is protected. It only says "this browser began setup", so it is not
// secret. This module owns the key string.
const setupStartedKey = (contractId: string) => `pq-setup-started:${contractId}`;

function storage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

export function markSetupStarted(contractId: string): void {
    try {
        storage()?.setItem(setupStartedKey(contractId), '1');
    } catch {
        // Quota exceeded: the flag only improves a label.
    }
}

export function clearSetupStarted(contractId: string): void {
    storage()?.removeItem(setupStartedKey(contractId));
}

export function isSetupStarted(contractId: string): boolean {
    return storage()?.getItem(setupStartedKey(contractId)) != null;
}

class AccountStatus {
    state: AccountState | null = $state(null);
    rules: ContextRule[] = $state([]);
    wasmHash: string | null = $state(null);
    loading = $state(false);
    error: unknown = $state(null);

    #contractId: string | null = null;
    // Bumped on every refresh and reset, so a slow read that was overtaken
    // cannot overwrite newer state (or state for a wallet that logged out).
    #generation = 0;

    constructor() {
        account.events.on('walletConnected', ({ contractId }) => {
            this.#contractId = contractId;
            void this.refresh().then((applied) => applied && this.#maybeToast(contractId));
        });
        account.events.on('walletDisconnected', () => this.#reset());
    }

    /**
     * Reads the account's rules and code hash, and classifies them. Resolves
     * true when this call's result was applied, false when it was overtaken or
     * there is no wallet.
     */
    async refresh(): Promise<boolean> {
        const contractId = this.#contractId;
        if (!contractId) return false;
        const generation = ++this.#generation;
        this.loading = true;
        this.error = null;
        try {
            const [rules, wasmHash] = await Promise.all([
                readAllRules(account),
                readAccountWasmHash(rpc, contractId),
            ]);
            if (generation !== this.#generation) return false;
            this.rules = rules;
            this.wasmHash = wasmHash;
            this.state = classifyAccount(rules, wasmHash, accountContext(contractId));
            return true;
        } catch (err: unknown) {
            if (generation !== this.#generation) return false;
            console.error('[account-status]', err);
            this.state = null;
            this.rules = [];
            this.wasmHash = null;
            this.error = err;
            return true;
        } finally {
            if (generation === this.#generation) this.loading = false;
        }
    }

    #reset() {
        this.#generation++;
        this.#contractId = null;
        this.state = null;
        this.rules = [];
        this.wasmHash = null;
        this.error = null;
        this.loading = false;
    }

    #maybeToast(contractId: string) {
        // Skip if the user logged out or switched wallets while we read.
        if (contractId !== this.#contractId || !this.state) return;
        if (!isUnfinished(this.state, isSetupStarted(contractId))) return;
        toaster.warning({
            // Matches the settings badge for each state.
            title: this.state.kind === 'needs-repair' ? 'Needs attention' : 'Setup unfinished',
            description: 'Your post-quantum protection is not finished.',
            action: {
                label: 'Resume',
                onClick: () => void goto(resolve('/settings')),
            },
        });
    }
}

export const accountStatus = new AccountStatus();
