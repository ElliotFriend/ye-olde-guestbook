import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    handlers: {} as Record<string, (e: { contractId: string }) => void>,
    toast: vi.fn(),
    readAllRules: vi.fn(),
}));

vi.mock('#lib/stellar/smartAccountClient.js', () => ({
    account: { events: { on: (n: string, f: never) => (h.handlers[n] = f) } },
    accountContext: () => ({}),
}));
vi.mock('#lib/stellar/rpc.js', () => ({ rpc: {} }));
vi.mock('#lib/toaster.js', () => ({ toaster: { warning: h.toast } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('#lib/stellar/pq/accountState.js', () => ({
    readAllRules: h.readAllRules,
    readAccountWasmHash: async () => 'hash',
    classifyAccount: () => ({ kind: 'recovery-added' }),
}));

const { accountStatus } = await import('./AccountStatus.svelte.js');

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('AccountStatus', () => {
    beforeEach(() => h.toast.mockClear());

    it('toasts once when walletConnected fires twice', async () => {
        let release!: () => void;
        h.readAllRules
            .mockImplementationOnce(() => new Promise((r) => (release = () => r([]))))
            .mockResolvedValueOnce([]);
        h.handlers.walletConnected!({ contractId: 'C1' });
        h.handlers.walletConnected!({ contractId: 'C1' });
        await flush();
        release();
        await flush();
        expect(h.toast).toHaveBeenCalledTimes(1);
        expect(accountStatus.state?.kind).toBe('recovery-added');
    });
});
