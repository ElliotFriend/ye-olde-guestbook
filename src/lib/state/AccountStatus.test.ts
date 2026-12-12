import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    handlers: {} as Record<string, (e: { contractId: string }) => void>,
    toast: vi.fn(),
    readAllRules: vi.fn(),
    kind: 'recovery-added',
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
    classifyAccount: () => ({ kind: h.kind }),
}));

const { accountStatus } = await import('./AccountStatus.svelte.js');

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('AccountStatus', () => {
    beforeEach(() => {
        h.toast.mockClear();
        h.kind = 'recovery-added';
    });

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

    it('titles the toast by state: unfinished setup, or an account that needs repair', async () => {
        h.readAllRules.mockResolvedValue([]);
        h.handlers.walletConnected!({ contractId: 'C2' });
        await flush();
        expect(h.toast).toHaveBeenLastCalledWith(
            expect.objectContaining({ title: 'Setup unfinished' }),
        );

        h.kind = 'needs-repair';
        h.handlers.walletConnected!({ contractId: 'C3' });
        await flush();
        expect(h.toast).toHaveBeenLastCalledWith(
            expect.objectContaining({ title: 'Needs attention' }),
        );
    });
});
