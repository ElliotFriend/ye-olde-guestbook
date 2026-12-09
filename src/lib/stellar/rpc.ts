import { Server } from '@stellar/stellar-sdk/rpc';
import { PUBLIC_STELLAR_RPC_URL } from '$app/env/public';

/**
 * A configured Stellar RPC server instance used to interact with the network.
 *
 * This lives in its own module so server code can read from the network
 * without also constructing the browser-only smart account client.
 */
export const rpc = new Server(PUBLIC_STELLAR_RPC_URL);
