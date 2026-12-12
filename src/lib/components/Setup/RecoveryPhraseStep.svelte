<!--
    The only place a recovery phrase lives. In `new` mode it generates a phrase,
    shows it once, and asks for three of its words; in `enter` mode it takes a
    phrase the user typed. Either way it hands up only the phrase's key_data
    and clears the phrase from state as soon as that is derived. The phrase and
    every input are also cleared on pagehide, before a navigation, and on
    destroy. No <form>, so nothing can submit the phrase into a URL.
-->
<script lang="ts">
    import { onDestroy } from 'svelte';
    import { beforeNavigate } from '$app/navigation';
    import LoaderCircle from '@lucide/svelte/icons/loader-circle';
    import type { AccountContext } from '#lib/stellar/pq/accountState.js';
    import { generateRecoveryPhrase } from '#lib/stellar/pq/derive.js';
    import { describeSetupError, recoveryKeyDataFromPhrase } from '#lib/stellar/pq/setup.js';
    import { checkConfirmation, pickConfirmationIndexes } from './wizard.js';

    const WORD_COUNT = 24;
    const CONFIRM_COUNT = 3;

    let {
        mode,
        context,
        accepts = () => true,
        mismatchMessage = "That phrase doesn't match this account's recovery rule.",
        submitLabel = 'Check phrase',
        onkeydata,
        onworking,
    }: {
        mode: 'new' | 'enter';
        context: AccountContext;
        /** For `enter`: whether the derived key_data is the one expected. */
        accepts?: (keyData: Uint8Array) => boolean;
        mismatchMessage?: string;
        submitLabel?: string;
        onkeydata: (keyData: Uint8Array) => void;
        /** Told when deriving starts and ends, so the parent can hold other actions. */
        onworking?: (working: boolean) => void;
    } = $props();

    // `mode` is fixed for a mount: the wizard mounts one instance per step.
    const initialPhrase = () => (mode === 'new' ? generateRecoveryPhrase() : '');

    // `new` mode: the generated phrase and the confirmation answers.
    let phrase = $state(initialPhrase());
    let indexes = $state(pickConfirmationIndexes(CONFIRM_COUNT, WORD_COUNT));
    let answers = $state<string[]>(Array(CONFIRM_COUNT).fill(''));
    let confirming = $state(false);
    // `enter` mode: what the user typed.
    let typed = $state('');

    let working = $state(false);
    let message = $state<string | null>(null);

    let words = $derived(phrase ? phrase.split(' ') : []);

    function clearSecrets() {
        phrase = '';
        typed = '';
        answers = Array(CONFIRM_COUNT).fill('');
        confirming = false;
    }

    // A derive still running when this step goes away must not hand up key_data.
    let destroyed = false;

    beforeNavigate(clearSecrets);
    onDestroy(() => {
        destroyed = true;
        clearSecrets();
    });

    function setWorking(value: boolean) {
        working = value;
        onworking?.(value);
    }

    function handUp(keyData: Uint8Array) {
        clearSecrets();
        if (!destroyed) onkeydata(keyData);
    }

    /** After pagehide cleared it (a page restored from the back-forward cache), start over. */
    function newPhrase() {
        phrase = generateRecoveryPhrase();
        indexes = pickConfirmationIndexes(CONFIRM_COUNT, WORD_COUNT);
        answers = Array(CONFIRM_COUNT).fill('');
        confirming = false;
        message = null;
    }

    async function derive(source: string): Promise<Uint8Array | null> {
        try {
            return await recoveryKeyDataFromPhrase(
                source,
                context.contractId,
                context.mldsaVerifier,
            );
        } catch (err: unknown) {
            // Not logged: an error here may sit next to the phrase.
            message =
                describeSetupError(err)?.description ??
                "Couldn't read that phrase. Check each word and its order.";
            return null;
        }
    }

    async function confirmNew() {
        if (working) return;
        message = null;
        if (!checkConfirmation(phrase, indexes, answers)) {
            message =
                "Those words don't match the phrase. Show the words again and check each position.";
            return;
        }
        setWorking(true);
        try {
            const keyData = await derive(phrase);
            if (keyData) handUp(keyData);
        } finally {
            setWorking(false);
        }
    }

    async function submitTyped() {
        if (working) return;
        message = null;
        setWorking(true);
        try {
            const keyData = await derive(typed);
            if (!keyData) return;
            if (!accepts(keyData)) {
                message = mismatchMessage;
                return;
            }
            handUp(keyData);
        } finally {
            setWorking(false);
        }
    }
</script>

<svelte:window onpagehide={clearSecrets} />

<div class="space-y-4">
    {#if mode === 'new'}
        {#if !phrase}
            <p>The phrase was cleared when you left the page. Nothing was submitted with it.</p>
            <button
                type="button"
                class="btn preset-filled-primary-500"
                data-testid="recovery-phrase-regenerate"
                onclick={newPhrase}
            >
                Show a new phrase
            </button>
        {:else if !confirming}
            <!-- translate="no": page translation would send the words to a translation service. -->
            <ol
                class="grid grid-cols-2 sm:grid-cols-3 gap-2 list-none p-0"
                translate="no"
                data-testid="recovery-phrase"
            >
                {#each words as word, i (i)}
                    <li class="card preset-tonal-surface px-3 py-2 font-mono">
                        <span class="opacity-60 select-none">{i + 1}.</span>
                        <span data-testid="recovery-phrase-word">{word}</span>
                    </li>
                {/each}
            </ol>
            <div>
                <p class="font-bold">Account address</p>
                <p class="font-mono break-all" data-testid="recovery-phrase-address">
                    {context.contractId}
                </p>
            </div>
            <p class="card preset-tonal-warning p-3">
                Write these words down, with your account address. They are shown once. This phrase
                is one recovery strategy, not the only one: it can replace your passkey if you lose
                it. It is also full, immediate control of this account, so anyone who has it can
                take the account. If you lose it and your passkey stops working, the account is
                gone.
            </p>
            <button
                type="button"
                class="btn preset-filled-primary-500"
                data-testid="recovery-phrase-written"
                onclick={() => {
                    message = null;
                    confirming = true;
                }}
            >
                I wrote them down
            </button>
        {:else}
            <p>To check your copy, enter these three words from your phrase.</p>
            <div class="grid gap-3 sm:grid-cols-3" translate="no">
                {#each indexes as index, i (index)}
                    <label class="label">
                        <span class="label-text">Word {index + 1}</span>
                        <input
                            class="input font-mono"
                            type="text"
                            spellcheck="false"
                            autocomplete="off"
                            autocapitalize="none"
                            autocorrect="off"
                            data-testid="recovery-confirm-input"
                            data-word-position={index + 1}
                            bind:value={answers[i]}
                        />
                    </label>
                {/each}
            </div>
            <div class="flex flex-wrap gap-2">
                <button
                    type="button"
                    class="btn preset-filled-primary-500"
                    data-testid="recovery-confirm-button"
                    disabled={working}
                    onclick={confirmNew}
                >
                    {#if working}<LoaderCircle class="animate-spin" />{/if}
                    <span>Confirm phrase</span>
                </button>
                <button
                    type="button"
                    class="btn preset-tonal-surface"
                    data-testid="recovery-phrase-show-again"
                    disabled={working}
                    onclick={() => {
                        message = null;
                        confirming = false;
                    }}
                >
                    Show the words again
                </button>
            </div>
        {/if}
    {:else}
        <label class="label">
            <span class="label-text">Recovery phrase (24 words, in order)</span>
            <textarea
                class="textarea font-mono"
                rows="4"
                translate="no"
                spellcheck="false"
                autocomplete="off"
                autocapitalize="none"
                autocorrect="off"
                data-testid="recovery-phrase-input"
                bind:value={typed}></textarea>
        </label>
        <button
            type="button"
            class="btn preset-filled-primary-500"
            data-testid="recovery-phrase-submit"
            disabled={working || !typed.trim()}
            onclick={submitTyped}
        >
            {#if working}<LoaderCircle class="animate-spin" />{/if}
            <span>{submitLabel}</span>
        </button>
    {/if}

    {#if message}
        <p class="card preset-tonal-error p-3" role="alert" data-testid="recovery-phrase-error">
            {message}
        </p>
    {/if}
</div>
