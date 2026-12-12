<script lang="ts">
    import { Dialog, Portal } from '@skeletonlabs/skeleton-svelte';
    import { goto } from '$app/navigation';
    import { resolve } from '$app/paths';
    import { toaster } from '#lib/toaster.js';
    import { account, userDismissedPasskey } from '#lib/stellar/smartAccountClient.js';
    import { registrationPrfFrom } from '#lib/stellar/pq/prf.js';
    import { handOffSignupPrf } from '#lib/state/pendingSetup.js';
    import { PUBLIC_NATIVE_TOKEN_CONTRACT } from '$app/env/public';
    import { wallet } from '#lib/state/UserState.svelte.js';

    import LoaderCircle from '@lucide/svelte/icons/loader-circle';

    let username: string = $state('');
    let isSigningUp: boolean = $state(false);

    async function signup() {
        isSigningUp = true;
        console.log('signing up');
        try {
            const { rawResponse, contractId, fundResult, submitResult } =
                await account.createWallet('Ye Olde Guestbook', username, {
                    // deploys the smart account through the relayer and
                    // connects once the deployment has landed
                    autoSubmit: true,
                    // tops up the new account from Friendbot so the user has
                    // some Testnet XLM to work with
                    autoFund: true,
                    // required when `autoFund: true`
                    nativeTokenContract: PUBLIC_NATIVE_TOKEN_CONTRACT,
                });

            // Read the PRF result first: this copies the output and zeroes the
            // response's buffer, so a deploy that reports failure leaves no
            // secret behind. (If createWallet throws, we never see rawResponse
            // and can't zero it.) No rawResponse counts as no PRF.
            const prf = rawResponse
                ? registrationPrfFrom(rawResponse)
                : { enabled: false, output: null };

            if (!submitResult?.success) {
                prf.output?.fill(0);
                throw submitResult?.error ?? new Error('failed to deploy smart account');
            }

            console.log('[signup] contractAddress', wallet.contractAddress);

            // Funding is a convenience, not a reason to fail signup.
            if (fundResult && !fundResult.success) {
                console.warn('[fund]', fundResult.error);
            }

            // The kit connected before funding ran, so a logout (or another
            // signup) may have ended this session since. Hand off to the wizard
            // only while the kit still holds this account. The page state is
            // what marks the visit as a hand-off; it carries only the account.
            const stillConnected = account.contractId === contractId;
            const handoff = { state: { signupHandoff: contractId } };
            if (prf.output) {
                // The wizard's Derive step counts this as the first derivation.
                // Zeroed instead if the session ended.
                if (handOffSignupPrf(contractId, prf.output, account.contractId)) {
                    await goto(resolve('/settings?setup=1'), handoff);
                }
            } else if (prf.enabled) {
                // PRF works, but create() gave no output: Derive runs both ceremonies.
                if (stillConnected) await goto(resolve('/settings?setup=1'), handoff);
            } else {
                toaster.info({
                    title: 'Account created',
                    description:
                        "This passkey didn't report support for the post-quantum key, so for now the account is protected by your passkey alone.",
                });
            }
        } catch (err: unknown) {
            if (userDismissedPasskey(err)) {
                toaster.warning({
                    title: 'Cancelled',
                    description: 'Passkey prompt dismissed.',
                });
                return;
            }

            console.error('[signup]', err);
            toaster.error({
                title: 'Error',
                description: 'Something went wrong signing up. Please try again later.',
            });
        } finally {
            isSigningUp = false;
        }
    }
</script>

<Dialog closeOnInteractOutside={false}>
    <Dialog.Trigger class="btn preset-filled">Signup</Dialog.Trigger>
    <Portal>
        <Dialog.Backdrop class="fixed inset-0 z-50 bg-surface-50-950/50 backdrop-blur-sm" />
        <Dialog.Positioner class="fixed inset-0 z-50 flex justify-center items-center p-4">
            <Dialog.Content
                class="card bg-surface-100-900 p-4 space-y-4 shadow-xl w-sm max-w-screen-sm z-100"
            >
                <header class="flex justify-between items-center">
                    <Dialog.Title class="text-lg font-bold">Enter Name</Dialog.Title>
                </header>
                <Dialog.Description>Please provide your username below.</Dialog.Description>
                <input class="input" type="text" bind:value={username} />
                <footer class="flex justify-end gap-4">
                    <Dialog.CloseTrigger class="btn preset-tonal">Cancel</Dialog.CloseTrigger>
                    <button
                        type="button"
                        class="btn preset-filled"
                        onclick={signup}
                        disabled={isSigningUp}
                    >
                        {#if isSigningUp}
                            <LoaderCircle class="animate-spin" />
                        {:else}
                            Confirm
                        {/if}
                    </button>
                </footer>
            </Dialog.Content>
        </Dialog.Positioner>
    </Portal>
</Dialog>
