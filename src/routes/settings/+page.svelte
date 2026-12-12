<script lang="ts">
    import { page } from '$app/state';
    import { afterNavigate, goto } from '$app/navigation';
    import { resolve } from '$app/paths';
    import { wallet } from '#lib/state/UserState.svelte.js';
    import { accountStatus, isSetupStarted } from '#lib/state/AccountStatus.svelte.js';
    import { accountContext } from '#lib/stellar/smartAccountClient.js';
    import Login from '#lib/components/ConnectButtons/Login.svelte';
    import ProtectionBadge from '#lib/components/Settings/ProtectionBadge.svelte';
    import RuleList from '#lib/components/Settings/RuleList.svelte';
    import SetupWizard from '#lib/components/Setup/SetupWizard.svelte';
    import {
        NO_PRF_FALLBACK_DETAIL,
        describeCode,
        describeState,
        truncateHash,
    } from '#lib/components/Settings/labels.js';
    import { clearPendingFirstPrf } from '#lib/state/pendingSetup.js';

    let contractId = $derived(wallet.contractAddress);
    let accountState = $derived(accountStatus.state);
    // localStorage isn't reactive: reading `accountState` re-checks the flag after each refresh.
    let setupStarted = $derived(contractId && accountState ? isSetupStarted(contractId) : false);
    let description = $derived(accountState ? describeState(accountState, setupStarted) : null);
    let code = $derived(accountState ? describeCode(accountState) : null);
    let hasRecoveryRule = $derived(
        accountState?.kind === 'protected' ||
            accountState?.kind === 'recovery-added' ||
            (accountState?.kind === 'needs-repair' &&
                accountState.problem === 'multiple-recovery-rules'),
    );

    // Signup sends a PRF-capable passkey here with `?setup=1`, and marks that
    // navigation as a hand-off with page state naming the new account. Each
    // navigation that arrives with `?setup=1` bumps this, so a second signup in
    // the same page session is handled too. Keyed by navigation, not by href: the shallow
    // goto below leaves `page.url` unchanged.
    let setupNavigation = $state(0);
    let handledSetupNavigation = 0;
    afterNavigate(({ to }) => {
        if (to?.url.searchParams.get('setup') === '1') setupNavigation += 1;
    });
    // The account signup's hand-off opened the wizard for, kept after the URL
    // drops `?setup=1`. A bookmarked or replayed `?setup=1` carries no
    // hand-off state, so it leaves this alone and the fallback copy still shows.
    let openedFromSignupFor = $state<string | null>(null);
    let setupArea = $state<HTMLElement>();
    // Shown to a current-code passkey-only account that hasn't begun setup:
    // after signup without PRF, or before the user tries the wizard.
    let showFallback = $derived(
        accountState?.kind === 'passkey-only' &&
            accountState.code === 'current' &&
            !setupStarted &&
            openedFromSignupFor !== contractId,
    );

    // Acts on `?setup=1` once the account has a classified state, then drops it
    // from the URL so a reload doesn't reopen the wizard. The wizard still
    // opens on its intro; this brings it into view. Any other state has no use
    // for signup's PRF output, so it is zeroed. An effect because it syncs with
    // things outside Svelte: the URL, the scroll position, and pendingSetup.
    $effect(() => {
        if (setupNavigation === handledSetupNavigation || !accountState) return;
        handledSetupNavigation = setupNavigation;
        if (accountState.kind === 'passkey-only' || accountState.kind === 'recovery-added') {
            if (contractId && page.state.signupHandoff === contractId) {
                openedFromSignupFor = contractId;
            }
            setupArea?.scrollIntoView({ block: 'start' });
        } else {
            clearPendingFirstPrf();
        }
        void goto(resolve('/settings'), {
            replace: true,
            shallow: true,
            state: { ...page.state, signupHandoff: undefined },
        });
    });
</script>

<div class="max-w-2xl mx-auto space-y-6">
    <h1 class="h2">Security settings</h1>

    {#if !contractId}
        <p>Log in to see the security settings for your account.</p>
        <Login />
    {:else if accountStatus.loading && !accountState}
        <p>Reading your account...</p>
    {:else if accountStatus.error}
        <div class="space-y-2">
            <p>Couldn't read your account's security settings.</p>
            {#if isSetupStarted(contractId)}
                <p>Nothing you finished is lost. Reload to continue setup.</p>
            {/if}
            <button class="btn preset-tonal-primary" onclick={() => accountStatus.refresh()}>
                Try again
            </button>
        </div>
    {:else if accountState && description}
        <section class="space-y-2">
            <h2 class="h4">Protection status</h2>
            <ProtectionBadge state={accountState} {setupStarted} />
            {#each description.details as detail (detail)}
                <p>{detail}</p>
            {/each}
            {#if showFallback}
                <p data-testid="no-prf-fallback">{NO_PRF_FALLBACK_DETAIL}</p>
            {/if}
        </section>

        {#if code}
            <section class="space-y-1">
                <h2 class="h4">Account code</h2>
                <p>{code}</p>
                {#if accountStatus.wasmHash}
                    <p class="text-sm opacity-80 font-mono">
                        {truncateHash(accountStatus.wasmHash)}
                    </p>
                {/if}
            </section>
        {/if}

        {#if accountState.kind !== 'unrecognized'}
            <section class="space-y-2">
                <h2 class="h4">Rules and signers</h2>
                <RuleList
                    rules={accountStatus.rules}
                    state={accountState}
                    context={accountContext(contractId)}
                />
            </section>
        {/if}

        {#if hasRecoveryRule}
            <p class="card preset-tonal-warning p-3">
                Your recovery phrase is full control of this account, right now. The scope policy
                only blocks direct calls; with a small helper contract, someone holding the phrase
                can add their own key and remove yours in a single transaction. Keep it as safe as
                the account is worth.
            </p>
        {/if}

        {#if accountState.kind !== 'unrecognized'}
            <!-- Mounted for protected too, so the wizard can show its last screen; it draws nothing otherwise. -->
            <section data-testid="setup-action-area" bind:this={setupArea}>
                <SetupWizard />
            </section>
        {/if}
    {/if}
</div>
