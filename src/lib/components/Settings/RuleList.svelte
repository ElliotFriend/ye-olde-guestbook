<script lang="ts">
    import type { ContextRule } from 'smart-account-kit';
    import type { AccountContext, AccountState } from '#lib/stellar/pq/accountState.js';
    import { isGuestbookMlDsaSigner } from '#lib/stellar/pq/mldsaSigner.js';

    let {
        rules,
        state,
        context,
    }: { rules: ContextRule[]; state: AccountState; context: AccountContext } = $props();

    // Which rule is the recovery rule comes from the classifier, never from a
    // rule's name alone.
    let recoveryIds = $derived.by(() => {
        if (state.kind === 'protected' || state.kind === 'recovery-added') {
            return new Set([state.recoveryRuleId]);
        }
        if (state.kind === 'needs-repair' && state.problem === 'multiple-recovery-rules') {
            return new Set(state.recoveryRules.map((r) => r.id));
        }
        return new Set<number>();
    });

    function signerLabel(rule: ContextRule, signer: ContextRule['signers'][number]): string {
        if (recoveryIds.has(rule.id)) return 'Recovery (ML-DSA-65, from your phrase)';
        if (isGuestbookMlDsaSigner(signer, context.mldsaVerifier)) {
            return 'ML-DSA-65 (derived from your passkey)';
        }
        if (signer.tag === 'External' && signer.values[0] === context.webauthnVerifier) {
            return 'Passkey (P-256)';
        }
        return 'Unknown signer';
    }
</script>

<ul class="space-y-3">
    {#each rules as rule (rule.id)}
        <li class="card preset-tonal-surface p-3 space-y-1">
            <p class="font-bold">Rule {rule.id}</p>
            <ul class="list-disc pl-5">
                {#each rule.signers as signer, i (i)}
                    <li>{signerLabel(rule, signer)}</li>
                {/each}
            </ul>
            {#if recoveryIds.has(rule.id)}
                <p class="text-sm opacity-80">
                    Limited to signer changes by the recovery scope policy
                </p>
            {/if}
        </li>
    {/each}
</ul>
