import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
    PRIVATE_RELAYER_BASE_URL: { static: true },
    PRIVATE_RELAYER_API_KEY: { static: true },
    PUBLIC_STELLAR_RPC_URL: { public: true, static: true },
    PUBLIC_STELLAR_NETWORK_PASSPHRASE: { public: true, static: true },
    PUBLIC_ACCOUNT_WASM_HASH: { public: true, static: true },
    PUBLIC_LEGACY_ACCOUNT_WASM_HASH: { public: true, static: true },
    PUBLIC_MLDSA_VERIFIER_ADDRESS: { public: true, static: true },
    PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS: { public: true, static: true },
    // Optional: unset or empty means the bindings' own contract ID.
    PUBLIC_GUESTBOOK_CONTRACT_ID: {
        public: true,
        static: true,
        schema: (value) => (value ? value : undefined),
    },
    PUBLIC_WEBAUTHN_VERIFIER_ADDRESS: { public: true, static: true },
    PUBLIC_NATIVE_TOKEN_CONTRACT: { public: true, static: true },
    PUBLIC_STELLAR_NETWORK: { public: true, static: true },
});
