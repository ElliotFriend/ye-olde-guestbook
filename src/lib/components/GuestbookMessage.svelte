<script lang="ts">
    import type { Message } from 'ye-olde-guestbook';
    import Identicon from '#lib/components/ui/Identicon.svelte';
    import StellarExpertLink from '#lib/components/ui/StellarExpertLink.svelte';

    import SquarePen from '@lucide/svelte/icons/square-pen';
    import Check from '@lucide/svelte/icons/check';
    import X from '@lucide/svelte/icons/x';

    import ye_olde_guestbook from '#lib/contracts/ye-olde-guestbook.js';
    import { account, RULE_0, describeSigningError } from '#lib/stellar/smartAccountClient.js';
    import { toaster } from '#lib/toaster.js';
    import { wallet } from '#lib/state/UserState.svelte.js';

    interface Props {
        message: Message;
        messageId: number;
    }
    let { message, messageId }: Props = $props();

    let isEditing: boolean = $state(false);
    let isLoading: boolean = $state(false);
    let messageTitle = $derived(message.title);
    let messageText = $derived(message.text);

    const cancelEdit = () => {
        messageTitle = message.title;
        messageText = message.text;
        isEditing = false;
    };

    const submitEdit = async () => {
        console.log('submitting message edit');
        isLoading = true;
        try {
            if (!wallet.contractAddress) {
                throw 'user missing contract address';
            }

            const at = await ye_olde_guestbook.edit_message({
                message_id: messageId,
                title: messageTitle,
                text: messageText,
            });

            const result = await account.signAndSubmit(at, RULE_0);

            if (!result.success) {
                throw result.error;
            }

            toaster.success({
                title: 'Success',
                description: 'Message edited successfully.',
            });
        } catch (err: unknown) {
            console.error('[edit]', err);
            toaster.error(
                describeSigningError(err) ?? {
                    title: 'Error',
                    description:
                        'Something went wrong editing your message. Please try again later.',
                },
            );
        } finally {
            isEditing = false;
            isLoading = false;
        }
    };
</script>

<section class="card w-full preset-tonal-primary">
    <div class="p-4 space-y-4">
        <div class="flex gap-8 justify-between">
            <div class="space-y-2 grow">
                {#if isEditing}
                    <label class="label">
                        <span class="label-text">Message Title</span>
                        <input
                            class="input"
                            title="Message Title"
                            type="text"
                            bind:value={messageTitle}
                        />
                    </label>
                    <label class="label">
                        <span class="label-text">Message Text</span>
                        <textarea
                            class="textarea"
                            rows="4"
                            title="Message Text"
                            bind:value={messageText}></textarea>
                    </label>
                {:else}
                    <h3 class="h3">
                        {messageTitle}
                    </h3>
                    <article>
                        <p>{messageText}</p>
                    </article>
                {/if}
            </div>
            {#if wallet.contractAddress && wallet.contractAddress === message.author}
                <div class="flex flex-row space-x-2">
                    {#if isEditing}
                        <div>
                            <button
                                type="button"
                                class="btn-icon btn-icon-sm preset-tonal-error"
                                onclick={cancelEdit}
                                disabled={isLoading}
                            >
                                <X />
                            </button>
                        </div>
                        <div>
                            <button
                                type="button"
                                class="btn-icon btn-icon-sm preset-tonal-success"
                                onclick={submitEdit}
                                disabled={isLoading}
                            >
                                <Check />
                            </button>
                        </div>
                    {:else}
                        <div>
                            <button
                                type="button"
                                class="btn-icon btn-icon-sm preset-tonal"
                                onclick={() => (isEditing = true)}
                            >
                                <SquarePen />
                            </button>
                        </div>
                    {/if}
                </div>
            {/if}
        </div>
        <hr class="opacity-50" />
        <footer
            class="w-full p-4 flex flex-col md:flex-row justify-start md:justify-between space-y-2 md:space-y-0 md:space-x-4"
        >
            <div class="flex flex-row space-x-4">
                <div class="self-center">
                    <Identicon address={message.author} />
                </div>
                <div class="flex flex-col space-y-1 overflow-hidden">
                    <h6 class="h6">Author</h6>
                    <StellarExpertLink target={message.author} />
                </div>
            </div>
            <div>
                <small>At ledger <StellarExpertLink target={message.ledger} /></small>
            </div>
        </footer>
    </div>
</section>
