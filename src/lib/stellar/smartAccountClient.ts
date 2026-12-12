import { Api } from '@stellar/stellar-sdk/rpc';
import {
    Account,
    Address,
    BASE_FEE,
    Contract,
    TransactionBuilder,
    scValToNative,
} from '@stellar/stellar-sdk';
import {
    SmartAccountKit,
    IndexedDBStorage,
    WalletAmbiguousError,
    WalletCodeNotAcceptedError,
    WalletOwnershipError,
    WalletProvenanceError,
} from 'smart-account-kit';
import type { ContextRule, SignAndSubmitOptions } from 'smart-account-kit';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { browser } from '$app/env';
import { rpc } from '#lib/stellar/rpc.js';
import { withPrf } from '#lib/stellar/pq/prf.js';
import { isGuestbookMlDsaSigner } from '#lib/stellar/pq/mldsaSigner.js';
import { createMlDsaCosigner } from '#lib/stellar/pq/cosigner.js';
import { assertKitPatched } from '#lib/stellar/pq/kitPatched.js';
import type { AccountContext } from '#lib/stellar/pq/accountState.js';

export { describeSigningError } from '#lib/stellar/pq/errors.js';

import {
    PUBLIC_STELLAR_RPC_URL,
    PUBLIC_STELLAR_NETWORK_PASSPHRASE,
    PUBLIC_ACCOUNT_WASM_HASH,
    PUBLIC_LEGACY_ACCOUNT_WASM_HASH,
    PUBLIC_MLDSA_VERIFIER_ADDRESS,
    PUBLIC_WEBAUTHN_VERIFIER_ADDRESS,
    PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS,
    PUBLIC_NATIVE_TOKEN_CONTRACT,
} from '$app/env/public';

const cosignAuthEntry = createMlDsaCosigner({
    verifierAddress: PUBLIC_MLDSA_VERIFIER_ADDRESS,
    getContextRule: async (id) => (await account.rules.get(id)).result,
});

/** True when rule 0 holds a guestbook ML-DSA signer. */
function rule0HasGuestbookMlDsa(rule: ContextRule): boolean {
    return rule.signers.some((s) => isGuestbookMlDsaSigner(s, PUBLIC_MLDSA_VERIFIER_ADDRESS));
}

/** The unwrapped ceremony functions, for `runPrfCeremony`. */
export const webAuthnFns = { startRegistration, startAuthentication };

/**
 * How many ledgers a signed auth entry stays valid (about five minutes). Setup
 * retries wait for an unsubmitted entry to expire, and the kit's one-hour
 * default would make that wait an hour. App transactions are signed and
 * submitted at once, so nothing else changes.
 */
export const SIGNATURE_EXPIRATION_LEDGERS = 60;

/**
 * The smart account client. Wallets are OpenZeppelin smart account contracts,
 * authenticated with WebAuthn passkeys.
 */
export const account: SmartAccountKit = new SmartAccountKit({
    rpcUrl: PUBLIC_STELLAR_RPC_URL,
    signatureExpirationLedgers: SIGNATURE_EXPIRATION_LEDGERS,
    networkPassphrase: PUBLIC_STELLAR_NETWORK_PASSPHRASE,
    accountWasmHash: PUBLIC_ACCOUNT_WASM_HASH,
    // New wallets run the current code; wallets created earlier run the legacy
    // code and keep working.
    acceptedWasmHashes: [PUBLIC_ACCOUNT_WASM_HASH, PUBLIC_LEGACY_ACCOUNT_WASM_HASH],
    acceptedBirthWasmHashes: [PUBLIC_ACCOUNT_WASM_HASH, PUBLIC_LEGACY_ACCOUNT_WASM_HASH],
    // Creating a passkey always asks for PRF. A login asks only when rule 0
    // holds an ML-DSA signer, since some authenticators fail a get with PRF.
    webAuthn: withPrf(webAuthnFns, {
        requestPrfOnGet: async () => {
            const id = account.contractId;
            if (!id) return false;
            return rule0HasGuestbookMlDsa((await account.rules.get(0)).result);
        },
    }),
    // Cosign with the ML-DSA key when rule 0 holds a guestbook ML-DSA signer.
    cosignAuthEntry,
    webauthnVerifierAddress: PUBLIC_WEBAUTHN_VERIFIER_ADDRESS,
    // Transactions are POSTed to our own `/api/send` route, which forwards them
    // on to the OpenZeppelin Relayer Channels service. The Channels API key
    // stays server-side.
    relayerUrl: '/api/send',
    // IndexedDB isn't available while server-rendering, but the kit is only
    // ever driven from the browser anyway.
    storage: browser ? new IndexedDBStorage() : undefined,
    // the "relying-party" name will be displayed in the passkey prompt from the
    // user's authenticator
    rpName: 'Ye Olde Guestbook',
    timeoutInSeconds: 30,
});

// Fail at module init if the kit isn't our patched build.
assertKitPatched(account, cosignAuthEntry);

/**
 * Every app transaction is authorized by context rule 0, the default rule that
 * holds the account's signers. Never rely on the kit's resolver.
 */
export const RULE_0: Pick<SignAndSubmitOptions, 'resolveContextRuleIds'> = {
    resolveContextRuleIds: () => [0],
};

/**
 * Read an address's native XLM balance by simulating a `balance` call against
 * the native Stellar Asset Contract.
 *
 * @param address - The address whose balance to read
 * @returns The balance, in stroops
 */
export async function getNativeBalance(address: string): Promise<bigint> {
    const transaction = new TransactionBuilder(
        // We use a dummy account for simulation-only transactions.
        new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0'),
        {
            fee: BASE_FEE,
            networkPassphrase: PUBLIC_STELLAR_NETWORK_PASSPHRASE,
        },
    )
        .addOperation(
            new Contract(PUBLIC_NATIVE_TOKEN_CONTRACT).call(
                'balance',
                new Address(address).toScVal(),
            ),
        )
        .setTimeout(30)
        .build();

    const simulation = await rpc.simulateTransaction(transaction);

    if (!Api.isSimulationSuccess(simulation) || !simulation.result) {
        throw new Error('Unable to read balance');
    }

    return scValToNative(simulation.result.retval) as bigint;
}

/**
 * Turn one of the kit's fail-closed connection errors into something we can
 * actually show a user.
 *
 * `connectWallet()` verifies how a wallet was created, what code it runs, and
 * that the passkey is a live signer on it. A failed check throws instead of
 * connecting, and most of those are not worth retrying with the same passkey.
 *
 * @param err - The error thrown by `connectWallet()`
 * @returns A toast title and description, or `null` if this wasn't a
 * connection-verification failure and the caller should fall back to its own
 * generic message
 */
export function describeConnectionError(
    err: unknown,
): { title: string; description: string } | null {
    if (err instanceof WalletAmbiguousError) {
        return {
            title: 'More than one wallet',
            description:
                'This passkey is registered to several smart accounts, and the guestbook has no way to ask which one you meant. Try the passkey you created here.',
        };
    }

    if (err instanceof WalletOwnershipError) {
        return {
            title: 'Passkey not recognized',
            description:
                "This passkey isn't a live signer on that smart account. Log in with the passkey you used when you signed up.",
        };
    }

    if (err instanceof WalletProvenanceError) {
        // This one is genuinely ambiguous. It covers a wallet whose creation
        // history failed verification (permanent) and an indexer that is
        // incomplete or lagging the network (transient), so the copy has to
        // leave room for waiting it out.
        return {
            title: "Couldn't verify this wallet",
            description:
                'We could not confirm how this smart account was created. If you just signed up, the indexer may still be catching up, so give it a moment and try again.',
        };
    }

    if (err instanceof WalletCodeNotAcceptedError) {
        return {
            title: 'Unsupported wallet',
            description:
                'That smart account runs contract code this app does not accept, which usually means it was upgraded elsewhere.',
        };
    }

    return null;
}

export { isPasskeyDismissal as userDismissedPasskey } from '#lib/stellar/pq/errors.js';

/** The addresses and code hashes that `classifyAccount` checks an account against. */
export function accountContext(contractId: string): AccountContext {
    return {
        contractId,
        mldsaVerifier: PUBLIC_MLDSA_VERIFIER_ADDRESS,
        webauthnVerifier: PUBLIC_WEBAUTHN_VERIFIER_ADDRESS,
        scopePolicy: PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS,
        currentWasmHash: PUBLIC_ACCOUNT_WASM_HASH,
        legacyWasmHash: PUBLIC_LEGACY_ACCOUNT_WASM_HASH,
    };
}
