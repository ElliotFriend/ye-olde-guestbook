import { describe, expect, it } from 'vitest';
import { MemoryStorage, SmartAccountKit } from 'smart-account-kit';
import { assertKitPatched } from './kitPatched';

const hook = async () => [];

describe('assertKitPatched', () => {
    it('passes for the real (patched) kit built with a hook', () => {
        const kit = new SmartAccountKit({
            rpcUrl: 'https://rpc.invalid',
            networkPassphrase: 'Test SDF Network ; September 2015',
            accountWasmHash: 'a'.repeat(64),
            webauthnVerifierAddress: 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK',
            storage: new MemoryStorage(),
            cosignAuthEntry: hook,
        });
        expect(() => assertKitPatched(kit, hook)).not.toThrow();
    });

    it('throws when the kit did not retain the hook', () => {
        expect(() => assertKitPatched({}, hook)).toThrow(
            /missing the guestbook cosignAuthEntry patch/,
        );
    });
});
