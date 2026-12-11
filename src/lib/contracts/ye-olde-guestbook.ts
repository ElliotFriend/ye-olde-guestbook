import { Client, networks } from 'ye-olde-guestbook';
import { PUBLIC_STELLAR_RPC_URL, PUBLIC_GUESTBOOK_CONTRACT_ID } from '$app/env/public';

// An optional env override (for a dev guestbook) wins over the bindings' ID.
export const GUESTBOOK_CONTRACT_ID: string =
    PUBLIC_GUESTBOOK_CONTRACT_ID || networks.testnet.contractId;

export default new Client({
    ...networks.testnet,
    contractId: GUESTBOOK_CONTRACT_ID,
    rpcUrl: PUBLIC_STELLAR_RPC_URL,
});
