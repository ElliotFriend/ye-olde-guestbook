<script lang="ts">
    import { Popover, Portal } from '@skeletonlabs/skeleton-svelte';
    import { Soroban } from '@stellar/stellar-sdk';

    import Settings from '@lucide/svelte/icons/settings';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Copy from '@lucide/svelte/icons/copy';
    import Wallet from '@lucide/svelte/icons/wallet';
    import CircleDollarSign from '@lucide/svelte/icons/circle-dollar-sign';
    import LogOut from '@lucide/svelte/icons/log-out';
    import LoaderCircle from '@lucide/svelte/icons/loader-circle';
    import ShieldCheck from '@lucide/svelte/icons/shield-check';

    import { toaster } from '#lib/toaster.js';
    import { wallet } from '#lib/state/UserState.svelte.js';
    import { accountStatus, isSetupStarted } from '#lib/state/AccountStatus.svelte.js';
    import ProtectionBadge from '#lib/components/Settings/ProtectionBadge.svelte';
    import { resolve } from '$app/paths';
    import { seContractLink } from '#lib/stellar/stellarExpert.js';
    import { account, getNativeBalance } from '#lib/stellar/smartAccountClient.js';
    import { PUBLIC_NATIVE_TOKEN_CONTRACT } from '$app/env/public';
    import Identicon from '#lib/components/ui/Identicon.svelte';
    import TruncatedAddress from '#lib/components/ui/TruncatedAddress.svelte';
    import DonateButton from './DonateButton.svelte';

    let balance: string = $state('0');
    let isFunding: boolean = $state(false);

    const balanceFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

    // Stroops to XLM as an exact decimal string, then cut to two decimals with
    // string math, so we never show more than the real balance
    let displayBalance = $derived.by(() => {
        const [whole, fraction = ''] = Soroban.formatTokenAmount(balance, 7).split('.');
        return balanceFormat.format(Number(`${whole}.${fraction.slice(0, 2)}`));
    });

    async function getBalance() {
        console.log('[settings] fetching balances');
        try {
            balance = (await getNativeBalance(wallet.contractAddress!)).toString();
        } catch (err: unknown) {
            console.error('[balance]', err);
            toaster.error({
                title: 'Error',
                description: 'Something went wrong checking your balance. Please try again later.',
            });
        }
    }

    // `account.fundWallet()` reports expected failures in the result rather
    // than throwing, but `toaster.promise` depends on that rejection.
    async function fundWallet() {
        const result = await account.fundWallet(PUBLIC_NATIVE_TOKEN_CONTRACT);

        if (!result.success) {
            throw result.error;
        }

        return result;
    }

    async function fund() {
        console.log('funding wallet');
        isFunding = true;

        toaster.promise(fundWallet(), {
            loading: {
                title: 'Loading...',
                description: 'You got it! Awaiting airdrop.',
            },
            success: () => {
                getBalance();
                return {
                    title: 'Success',
                    description: 'Funds received. Congrats!',
                };
            },
            error: (err: unknown) => {
                console.error('[fund]', err);
                return {
                    title: 'Error',
                    description: 'Something went funding smart wallet. Please try again later.',
                };
            },
            finally: () => {
                isFunding = false;
            },
        });
    }

    async function copyAddress() {
        if (!wallet.contractAddress) {
            return;
        }

        try {
            await navigator.clipboard.writeText(wallet.contractAddress);
            toaster.success({ title: 'Copied', description: 'Smart account address copied.' });
        } catch (err: unknown) {
            console.error('[copy]', err);
            toaster.error({ title: 'Copy failed', description: 'Your browser blocked the copy.' });
        }
    }

    async function logout() {
        try {
            await account.disconnect();
        } catch (err: unknown) {
            console.error('[logout]', err);
            toaster.error({
                title: 'Error',
                description: 'Something went wrong logging out. Please try again later.',
            });
        }
    }
</script>

<Popover>
    <Popover.Trigger class="btn hover:preset-tonal-primary" aria-label="Account menu">
        <span><Settings /></span>
        <span><ChevronDown size="18" /></span>
    </Popover.Trigger>
    <Portal>
        <Popover.Positioner>
            <Popover.Content class="card shadow-lg bg-surface-200-800 p-4 space-y-4 max-w-[320px]">
                <div class="flex gap-4 w-full justify-between">
                    <div>
                        <Identicon address={wallet.contractAddress!} />
                    </div>
                    <div class="flex flex-col gap-px">
                        <div class="text-right"><small>Balance</small></div>
                        {#await getBalance() then}
                            <div>
                                <h4 class="h4">
                                    {displayBalance}<small>XLM</small>
                                </h4>
                            </div>
                        {/await}
                    </div>
                </div>
                <div>
                    <p class="font-bold">Your Wallet</p>
                    <div class="mt-1">
                        <div class="overflow-hidden flex items-center gap-3">
                            <TruncatedAddress address={wallet.contractAddress!} />
                            <button
                                type="button"
                                class="btn-icon btn-icon-sm preset-tonal-surface"
                                onclick={copyAddress}
                            >
                                <Copy />
                            </button>
                        </div>
                    </div>
                </div>
                <hr class="opacity-50" />
                <nav class="flex flex-col gap-2">
                    <button
                        class="btn preset-tonal-success w-full"
                        onclick={fund}
                        disabled={isFunding}
                    >
                        <span>
                            {#if isFunding}
                                <LoaderCircle class="animate-spin" />
                            {:else}
                                <CircleDollarSign />
                            {/if}
                        </span>
                        <span>Fund Wallet</span>
                    </button>
                    <!-- eslint-disable svelte/no-navigation-without-resolve -->
                    <a
                        href={seContractLink(wallet.contractAddress!)}
                        class="btn preset-tonal-surface"
                        target="_blank"
                    >
                        <!-- eslint-enable svelte/no-navigation-without-resolve -->
                        <span><Wallet /></span>
                        <span>View Wallet</span>
                    </a>
                    <DonateButton {getBalance} />
                    <a href={resolve('/settings')} class="btn preset-tonal-surface">
                        <span><ShieldCheck /></span>
                        <span>Security settings</span>
                        {#if accountStatus.state}
                            <ProtectionBadge
                                state={accountStatus.state}
                                setupStarted={isSetupStarted(wallet.contractAddress!)}
                            />
                        {/if}
                    </a>
                    <button class="btn preset-tonal-error w-full" onclick={logout}>
                        <span><LogOut /></span><span>Logout</span>
                    </button>
                </nav>
            </Popover.Content>
        </Popover.Positioner>
    </Portal>
</Popover>
