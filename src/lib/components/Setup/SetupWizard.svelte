<!--
    Drives the setup engine from the account's current state: upgrade a
    passkey-only account, resume one that has a recovery rule, or repair one
    that needs it. It opens on an intro and submits nothing until the user
    clicks; every step that prompts for the passkey has its own button (Safari
    only allows a passkey prompt right after a click). It marks setup started
    only once Derive succeeds or a step is about to submit, so a passkey that
    can't get past Derive isn't asked to finish. After each engine step it
    looks at the state the step returned, not at whether it resolved, to pick
    the next screen. It never holds a recovery phrase: that lives only in
    RecoveryPhraseStep, which hands up key_data. After signup, the intro button
    takes signup's PRF output and runs Derive with it at once, so the secret
    never sits in component state while the intro is open, and Derive needs
    only one more prompt. If that prompt's key doesn't match signup's, Derive
    falls back once to its usual two prompts before it calls the PRF unstable.
-->
<script lang="ts">
    import LoaderCircle from '@lucide/svelte/icons/loader-circle';
    import { wallet } from '#lib/state/UserState.svelte.js';
    import { takePendingFirstPrf } from '#lib/state/pendingSetup.js';
    import {
        accountStatus,
        clearSetupStarted,
        markSetupStarted,
    } from '#lib/state/AccountStatus.svelte.js';
    import {
        SIGNATURE_EXPIRATION_LEDGERS,
        account,
        accountContext,
        webAuthnFns,
    } from '#lib/stellar/smartAccountClient.js';
    import type { AccountState } from '#lib/stellar/pq/accountState.js';
    import { isPasskeyDismissal } from '#lib/stellar/pq/errors.js';
    import {
        RecoveryRuleMismatchError,
        SetupBusyError,
        UnexpectedAccountStateError,
        WalletChangedError,
        addRecoveryRule,
        addSigningKey,
        createSetupDeps,
        deriveStableSigningKey,
        describeSetupError,
        removeRecoveryRule,
        repairAddRecoveryRule,
        repairKeepRecoveryRule,
        upgradeCode,
        type SetupDeps,
    } from '#lib/stellar/pq/setup.js';
    import RecoveryPhraseStep from './RecoveryPhraseStep.svelte';
    import {
        LOST_PHRASE_PLAN,
        deriveAfterSignup,
        hasInChain,
        matchesRecoveryRule,
        prfFailedAtStart,
        planFor,
        stepFits,
        withStartedFlag,
        type StepId,
    } from './wizard.js';

    type Message = { title: string; description: string };

    const DISMISSED: Message = {
        title: 'Passkey prompt dismissed',
        description:
            "The passkey prompt was dismissed or refused, so nothing changed in this step. If you didn't dismiss it, your passkey or browser may not support the extension this needs.",
    };
    const GENERIC: Message = {
        title: 'Something went wrong',
        description: "This step didn't finish. You can try it again.",
    };
    const MOVED =
        'Your account changed while that step ran, so setup starts again from where the account now stands.';
    const SWITCHED = 'You switched accounts, so setup stopped. Start again to set up this account.';

    /** The Derive body while it runs with signup's PRF output as the first derivation. */
    const DERIVE_AFTER_SIGNUP =
        "Your passkey asks once more. Setup derives your post-quantum key again and checks that it matches the one from signup, so a passkey that can't produce it reliably is caught before anything is submitted. If they don't match, it asks twice more and checks those two instead.";

    const STEPS: Record<StepId, { title: string; body: string; button?: string }> = {
        derive: {
            title: 'Create your post-quantum key',
            body: "Your passkey asks twice. Setup derives your post-quantum key both times and checks that they match, so a passkey that can't produce it reliably is caught before anything is submitted.",
            button: 'Create post-quantum key',
        },
        code: {
            title: 'Upgrade the account code',
            body: 'This updates your account to the current account code. Your address and balance stay the same. One passkey prompt.',
            button: 'Upgrade account code',
        },
        phrase: {
            title: 'Your recovery phrase',
            body: 'Nothing is submitted in this step.',
        },
        recovery: {
            title: 'Add the recovery rule',
            body: "This adds a rule for the key from your recovery phrase, with the guestbook's scope policy attached in the same transaction. One passkey prompt.",
            button: 'Add recovery rule',
        },
        signer: {
            title: 'Add your post-quantum key',
            body: 'This adds your post-quantum key next to your passkey. From then on, signing with your passkey also needs a post-quantum key derived from it. One passkey prompt.',
            button: 'Add post-quantum key',
        },
        'enter-phrase': {
            title: 'Enter your recovery phrase',
            body: 'Type the 24 words you wrote down, in order. Setup checks them against your recovery rule before it adds your post-quantum key.',
        },
        'remove-recovery': {
            title: 'Start the recovery phrase over',
            body: "This deletes the recovery rule you set up earlier and shows you a new phrase. Use this only if you don't have the old one.",
            button: 'Delete the recovery rule',
        },
        'repair-recovery': {
            title: 'Add the recovery rule',
            body: 'This adds a recovery rule for the phrase you just confirmed. One passkey prompt; the transaction is signed with both your passkey and your post-quantum key.',
            button: 'Add recovery rule',
        },
        'keep-recovery': {
            title: 'Keep one recovery rule',
            body: 'Enter the recovery phrase you kept. Setup keeps the rule that matches it and removes the others, one passkey prompt each.',
            button: 'Remove the other rules',
        },
    };

    let contractId = $derived(wallet.contractAddress);

    // Not reactive: nothing renders from it, and $state would proxy it.
    let deps: SetupDeps | null = null;
    // The account the running flow belongs to. If the wallet switches, the flow stops.
    let flowContractId = $state<string | null>(null);
    let flowContext = $derived(flowContractId ? accountContext(flowContractId) : null);

    let plan = $state.raw<StepId[] | null>(null);
    let index = $state(0);
    let signingKeyData = $state.raw<Uint8Array | null>(null);
    let recoveryKeyData = $state.raw<Uint8Array | null>(null);
    let removeRuleId: number | null = null;
    let beforeLostPhrase = $state.raw<{ plan: StepId[]; index: number } | null>(null);

    let running = $state(false);
    let waiting = $state(false);
    let pollWarning = $state(false);
    let busy = $state(false);
    let done = $state(false);
    let error = $state.raw<Message | null>(null);
    let notice = $state<string | null>(null);
    let refreshing = $state(false);
    let phraseWorking = $state(false);
    // True only while Derive runs with signup's PRF output. The output itself
    // is never component state.
    let derivingWithSignupPrf = $state(false);

    let step = $derived(plan ? plan[index] : null);
    let walletChanged = $derived(plan !== null && contractId !== flowContractId);
    let progress = $derived(plan ? `Step ${index + 1} of ${plan.length}` : null);

    let intro = $derived.by(() => {
        const s = accountStatus.state;
        if (!s) return null;
        switch (s.kind) {
            case 'passkey-only':
                return {
                    title: 'Post-quantum protection',
                    body: `Setup adds a post-quantum key to your account, next to your passkey, and a recovery rule for a phrase you write down. ${s.code === 'legacy' ? 'Expect about five passkey prompts.' : 'Expect about four passkey prompts, or three right after signup.'} Your account address doesn't change.`,
                    warn: true,
                    button: 'Upgrade to post-quantum protection',
                };
            case 'recovery-added':
                return {
                    title: 'Setup unfinished',
                    body: "Your recovery rule is in place, but your post-quantum key isn't on the account yet. To finish, confirm your passkey twice, enter the recovery phrase you wrote down, and approve one more transaction. Your account address doesn't change.",
                    warn: true,
                    button: 'Resume setup',
                };
            case 'needs-repair':
                return s.problem === 'signer-without-recovery'
                    ? {
                          title: 'Repair: add a recovery rule',
                          body: 'Your post-quantum key has no recovery rule. Repair shows you a new recovery phrase to write down, then adds a recovery rule for it in one transaction.',
                          warn: false,
                          button: 'Start repair',
                      }
                    : {
                          title: 'Repair: keep one recovery rule',
                          body: `This account has more than one recovery rule. Enter the phrase you kept, and setup keeps its rule and removes the others.${s.signingKeyData ? '' : ' Then it adds your post-quantum key.'}`,
                          warn: false,
                          button: 'Start repair',
                      };
            default:
                return null;
        }
    });

    function clearKeys() {
        signingKeyData = null;
        recoveryKeyData = null;
        removeRuleId = null;
        beforeLostPhrase = null;
    }

    function start() {
        const state = accountStatus.state;
        const id = contractId;
        if (!state || !id || running || busy || refreshing) return;
        const next = planFor(state);
        if (!next) return;
        deps = {
            ...createSetupDeps(account, accountContext(id), webAuthnFns, {
                signatureExpirationLedgers: SIGNATURE_EXPIRATION_LEDGERS,
            }),
            onPollError: () => {
                pollWarning = true;
            },
            onWaiting: () => {
                waiting = true;
            },
        };
        // Taken on this click, not on mount; null unless signup just handed one over.
        let first = takePendingFirstPrf(id);
        if (first && next[0] !== 'derive') {
            first.fill(0);
            first = null;
        }
        flowContractId = id;
        clearKeys();
        error = null;
        notice = null;
        index = 0;
        plan = next;
        void accountStatus.refresh();
        if (first) void deriveWithSignupPrf(first);
    }

    /**
     * Run Derive at once with signup's PRF output, falling back once to the
     * two-ceremony Derive on a mismatch; zero it however that ends.
     */
    async function deriveWithSignupPrf(first: Uint8Array) {
        derivingWithSignupPrf = true;
        try {
            await runStep('derive', (d) => deriveAfterSignup((f) => deriveKey(d, f), first));
        } finally {
            first.fill(0);
            derivingWithSignupPrf = false;
        }
    }

    /** Back to the intro, which reads the account's state afresh. */
    function restart(message: string | null) {
        plan = null;
        index = 0;
        clearKeys();
        notice = message;
    }

    /** Restart, and hold the intro's start button until the account has been read again. */
    async function restartAndRefresh(message: string | null) {
        restart(message);
        refreshing = true;
        try {
            await accountStatus.refresh();
        } finally {
            refreshing = false;
        }
    }

    async function finish() {
        if (flowContractId) clearSetupStarted(flowContractId);
        plan = null;
        index = 0;
        clearKeys();
        done = true;
        await accountStatus.refresh();
    }

    async function afterStep(state: AccountState | null) {
        if (state?.kind === 'protected') {
            await finish();
            return;
        }
        const next = plan?.[index + 1];
        if (!next || (state && !stepFits(next, state))) {
            await restartAndRefresh(MOVED);
            return;
        }
        index += 1;
        if (state) await accountStatus.refresh();
    }

    function onStepError(err: unknown) {
        // Engine errors never carry a phrase; phrase errors stay in RecoveryPhraseStep.
        console.error('[setup]', err);
        if (hasInChain(err, SetupBusyError)) busy = true;
        // A passkey without stable PRF can't finish: drop a "Setup unfinished"
        // left by an earlier session.
        if (flowContractId && prfFailedAtStart(plan, index, err)) {
            clearSetupStarted(flowContractId);
            void accountStatus.refresh();
        }
        // The kit holds another wallet now: stop, as when the wallet switches between steps.
        if (hasInChain(err, WalletChangedError)) {
            void restartAndRefresh(SWITCHED);
            return;
        }
        // A retry can't succeed from a state the step doesn't start from: start
        // over from where the account stands.
        if (!isPasskeyDismissal(err) && hasInChain(err, UnexpectedAccountStateError)) {
            void restartAndRefresh(MOVED);
            return;
        }
        error = isPasskeyDismissal(err) ? DISMISSED : (describeSetupError(err) ?? GENERIC);
        if (hasInChain(err, RecoveryRuleMismatchError)) {
            recoveryKeyData = null;
            // Keep asks for the phrase again; elsewhere the account's rule changed under us.
            if (step !== 'keep-recovery') void restartAndRefresh(null);
        }
    }

    /** Mark setup started for the flow's account; refresh so the badge reads it. */
    function markStarted() {
        if (!flowContractId) return;
        markSetupStarted(flowContractId);
        void accountStatus.refresh();
    }

    async function runStep(id: StepId, work: (d: SetupDeps) => Promise<AccountState | null>) {
        const d = deps;
        if (running || busy || !d || walletChanged) return;
        running = true;
        error = null;
        notice = null;
        waiting = false;
        pollWarning = false;
        try {
            await afterStep(await withStartedFlag(id, markStarted, () => work(d)));
        } catch (err: unknown) {
            onStepError(err);
        } finally {
            running = false;
            waiting = false;
            pollWarning = false;
        }
    }

    /** `first` is signup's PRF output, when there is one; deriveStableSigningKey zeroes it. */
    async function deriveKey(d: SetupDeps, first?: Uint8Array): Promise<null> {
        const { keyData } = await deriveStableSigningKey(d, first);
        signingKeyData = keyData;
        return null;
    }

    function required<T>(value: T | null): T {
        if (value === null) throw new Error('A value from an earlier step is missing.');
        return value;
    }

    function runCurrent() {
        switch (step) {
            case 'derive':
                return runStep('derive', (d) => deriveKey(d));
            case 'code':
                return runStep('code', (d) => upgradeCode(d));
            case 'recovery':
                return runStep('recovery', (d) => addRecoveryRule(d, required(recoveryKeyData)));
            case 'signer':
                return runStep('signer', (d) =>
                    addSigningKey(d, required(signingKeyData), required(recoveryKeyData)),
                );
            case 'remove-recovery':
                return runStep('remove-recovery', (d) =>
                    removeRecoveryRule(d, required(removeRuleId)),
                );
            case 'repair-recovery':
                return runStep('repair-recovery', (d) =>
                    repairAddRecoveryRule(d, required(recoveryKeyData)),
                );
            case 'keep-recovery':
                return runStep('keep-recovery', (d) =>
                    repairKeepRecoveryRule(d, required(recoveryKeyData)),
                );
        }
    }

    function onPhraseKeyData(keyData: Uint8Array) {
        if (walletChanged) return;
        if (step !== 'phrase' && step !== 'enter-phrase' && step !== 'keep-recovery') return;
        recoveryKeyData = keyData;
        error = null;
        // The keep step submits with its own button once it has the key_data.
        if (step !== 'keep-recovery') index += 1;
    }

    function setPhraseWorking(working: boolean) {
        phraseWorking = working;
    }

    const acceptsRecoveryRule = (keyData: Uint8Array) =>
        matchesRecoveryRule(accountStatus.state, keyData);

    function lostPhrase() {
        const s = accountStatus.state;
        if (!plan || phraseWorking || s?.kind !== 'recovery-added') return;
        beforeLostPhrase = { plan, index };
        removeRuleId = s.recoveryRuleId;
        error = null;
        plan = [...LOST_PHRASE_PLAN];
        index = LOST_PHRASE_PLAN.indexOf('remove-recovery');
    }

    function cancelLostPhrase() {
        if (!beforeLostPhrase) return;
        plan = beforeLostPhrase.plan;
        index = beforeLostPhrase.index;
        beforeLostPhrase = null;
        removeRuleId = null;
        error = null;
    }
</script>

{#if done || plan || intro || error || notice}
    <div class="card preset-tonal-surface p-4 space-y-4" data-testid="setup-wizard">
        {#if walletChanged}
            <p class="card preset-tonal-primary p-3" data-testid="setup-notice">{SWITCHED}</p>
        {:else if notice}
            <p class="card preset-tonal-primary p-3" data-testid="setup-notice">{notice}</p>
        {/if}

        {#if done}
            <div class="space-y-2" data-testid="setup-done">
                <h2 class="h4">Post-quantum protection is on</h2>
                <p>
                    Signing with your passkey now also needs your post-quantum key. Your recovery
                    phrase can still act alone; see the warning above. The account's rules and
                    signers are listed there too.
                </p>
            </div>
        {:else if plan && step && flowContext && !walletChanged}
            {@const info = STEPS[step]}
            <div class="space-y-4" data-testid="setup-step" data-step={step}>
                <div class="space-y-1">
                    <p class="text-sm opacity-80" data-testid="setup-step-progress">{progress}</p>
                    <h2 class="h4">{info.title}</h2>
                    <p>
                        {step === 'derive' && derivingWithSignupPrf
                            ? DERIVE_AFTER_SIGNUP
                            : info.body}
                    </p>
                </div>

                {#if step === 'phrase'}
                    <RecoveryPhraseStep
                        mode="new"
                        context={flowContext}
                        onkeydata={onPhraseKeyData}
                        onworking={setPhraseWorking}
                    />
                {:else if step === 'enter-phrase'}
                    <RecoveryPhraseStep
                        mode="enter"
                        context={flowContext}
                        onworking={setPhraseWorking}
                        accepts={acceptsRecoveryRule}
                        onkeydata={onPhraseKeyData}
                    />
                    <button
                        type="button"
                        class="anchor"
                        data-testid="setup-lost-phrase"
                        disabled={phraseWorking}
                        onclick={lostPhrase}
                    >
                        I don't have my phrase
                    </button>
                {:else if step === 'keep-recovery' && !recoveryKeyData}
                    <RecoveryPhraseStep
                        mode="enter"
                        context={flowContext}
                        onworking={setPhraseWorking}
                        accepts={acceptsRecoveryRule}
                        mismatchMessage="That phrase doesn't match any of this account's recovery rules."
                        onkeydata={onPhraseKeyData}
                    />
                {:else if !busy}
                    <div class="flex flex-wrap gap-2">
                        <button
                            type="button"
                            class="btn preset-filled-primary-500"
                            data-testid="setup-step-button"
                            disabled={running}
                            onclick={runCurrent}
                        >
                            {#if running}<LoaderCircle class="animate-spin" />{/if}
                            <span>{error ? 'Try again' : info.button}</span>
                        </button>
                        {#if step === 'remove-recovery' && beforeLostPhrase}
                            <button
                                type="button"
                                class="btn preset-tonal-surface"
                                data-testid="setup-remove-cancel"
                                disabled={running}
                                onclick={cancelLostPhrase}
                            >
                                Cancel
                            </button>
                        {/if}
                    </div>
                {/if}

                {#if running && pollWarning}
                    <p class="text-sm" role="status" data-testid="setup-poll-warning">
                        Can't reach the network right now. Still checking whether that went through…
                        Reloading is safe.
                    </p>
                {:else if running && waiting}
                    <p class="text-sm" role="status" data-testid="setup-waiting">
                        Checking whether that went through…
                    </p>
                {/if}
            </div>
        {:else if intro}
            <div class="space-y-3" data-testid="setup-intro">
                <h2 class="h4">{intro.title}</h2>
                <p>{intro.body}</p>
                {#if intro.warn}
                    <p class="card preset-tonal-warning p-3">
                        After this, signing with your passkey also needs a post-quantum key derived
                        from it. If your passkey ever stops producing that key, your recovery phrase
                        is the way back in. This app can't use the phrase yet; account recovery
                        comes in a later update, and until then a lost or changed passkey can leave
                        the account stuck.
                    </p>
                {/if}
                {#if !busy}
                    <button
                        type="button"
                        class="btn preset-filled-primary-500"
                        data-testid="setup-start-button"
                        disabled={refreshing}
                        onclick={start}
                    >
                        {intro.button}
                    </button>
                {/if}
            </div>
        {/if}

        {#if error}
            <div
                class="card preset-tonal-error p-3 space-y-1"
                role="alert"
                data-testid="setup-error"
            >
                <p class="font-bold">{error.title}</p>
                <p>{error.description}</p>
                {#if busy}
                    <p>Reload this page to try again.</p>
                {/if}
            </div>
        {/if}
    </div>
{/if}
