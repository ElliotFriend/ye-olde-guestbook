<script lang="ts">
    import { wallet } from '#lib/state/UserState.svelte.js';
    import { accountStatus, isSetupStarted } from '#lib/state/AccountStatus.svelte.js';
    import { accountContext } from '#lib/stellar/smartAccountClient.js';
    import Login from '#lib/components/ConnectButtons/Login.svelte';
    import ProtectionBadge from '#lib/components/Settings/ProtectionBadge.svelte';
    import RuleList from '#lib/components/Settings/RuleList.svelte';
    import SetupWizard from '#lib/components/Setup/SetupWizard.svelte';
    import { describeCode, describeState, truncateHash } from '#lib/components/Settings/labels.js';

    let contractId = $derived(wallet.contractAddress);
    let state = $derived(accountStatus.state);
    // localStorage isn't reactive: reading `state` re-checks the flag after each refresh.
    let setupStarted = $derived(contractId && state ? isSetupStarted(contractId) : false);
    let description = $derived(state ? describeState(state, setupStarted) : null);
    let code = $derived(state ? describeCode(state) : null);
    let hasRecoveryRule = $derived(
        state?.kind === 'protected' ||
            state?.kind === 'recovery-added' ||
            (state?.kind === 'needs-repair' && state.problem === 'multiple-recovery-rules'),
    );
</script>

<div class="max-w-2xl mx-auto space-y-6">
    <h1 class="h2">Security settings</h1>

    {#if !contractId}
        <p>Log in to see the security settings for your account.</p>
        <Login />
    {:else if accountStatus.loading && !state}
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
    {:else if state && description}
        <section class="space-y-2">
            <h2 class="h4">Protection status</h2>
            <ProtectionBadge {state} {setupStarted} />
            {#each description.details as detail (detail)}
                <p>{detail}</p>
            {/each}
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

        {#if state.kind !== 'unrecognized'}
            <section class="space-y-2">
                <h2 class="h4">Rules and signers</h2>
                <RuleList
                    rules={accountStatus.rules}
                    {state}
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

        {#if state.kind !== 'unrecognized'}
            <!-- Mounted for protected too, so the wizard can show its last screen; it draws nothing otherwise. -->
            <section data-testid="setup-action-area">
                <SetupWizard />
            </section>
        {/if}
    {/if}
</div>
