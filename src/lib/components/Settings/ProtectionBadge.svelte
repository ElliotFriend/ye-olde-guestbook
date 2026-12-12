<script lang="ts">
    import type { AccountState } from '#lib/stellar/pq/accountState.js';
    import { describeState } from './labels.js';

    let { state, setupStarted = false }: { state: AccountState; setupStarted?: boolean } = $props();

    let description = $derived(describeState(state, setupStarted));

    const toneClass = {
        success: 'preset-filled-success-500',
        warning: 'preset-filled-warning-500',
        error: 'preset-filled-error-500',
        surface: 'preset-tonal-surface',
    } as const;
</script>

<span class="badge {toneClass[description.tone]}">{description.label}</span>
