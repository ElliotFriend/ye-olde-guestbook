<script lang="ts">
    import { wallet } from '#lib/state/UserState.svelte.js';
    // Imported here so it is listening before the silent reconnect below.
    import '#lib/state/AccountStatus.svelte.js';
    import { account } from '#lib/stellar/smartAccountClient.js';

    import Settings from './Settings.svelte';
    import Signup from './Signup.svelte';
    import Login from './Login.svelte';
    import { onMount } from 'svelte';

    onMount(async () => {
        try {
            // The kit keeps its own session, so this restores a returning user
            // without prompting them for their passkey again.
            const restored = await account.connectWallet();

            if (restored) {
                console.log('[connected] contractAddress', wallet.contractAddress);
            }
        } catch (err: unknown) {
            console.warn('[connect] silent reconnect failed:', err);
        }
    });
</script>

<div class="flex space-x-1 md:space-x-2">
    {#if !wallet.contractAddress}
        <Signup />
        <Login />
    {:else}
        <Settings />
    {/if}
</div>
