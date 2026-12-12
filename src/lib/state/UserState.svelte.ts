import { account } from '#lib/stellar/smartAccountClient.js';
import { clearPendingFirstPrf } from '#lib/state/pendingSetup.js';

class Wallet {
    contractAddress: string | null = $state(null);

    constructor() {
        account.events.on(
            'walletConnected',
            ({ contractId }) => (this.contractAddress = contractId),
        );
        account.events.on('walletDisconnected', () => {
            this.contractAddress = null;
            // Signup's PRF output never outlives the session it came from.
            clearPendingFirstPrf();
        });
    }
}

export const wallet = new Wallet();
