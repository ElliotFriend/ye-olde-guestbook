// Test only: the kit's `exports` map hides dist/kit/*; Vitest aliases these paths.
declare module 'smart-account-kit-internal/kit/auth-payload.js' {
    export const getAddressCredentials: (credentials: unknown) => { signature: unknown };
    export const readAuthPayload: (signature: unknown) => {
        context_rule_ids: number[];
        signers: Map<{ values: readonly unknown[] }, Uint8Array>;
    };
    export const withUpdatedAddressCredentials: (
        entry: import('@stellar/stellar-sdk').xdr.SorobanAuthorizationEntry,
        updates: { signatureExpirationLedger?: number },
    ) => import('@stellar/stellar-sdk').xdr.SorobanAuthorizationEntry;
}
declare module 'smart-account-kit-internal/kit/webauthn-ops.js' {
    export const signAuthEntry: (
        deps: unknown,
        entry: import('@stellar/stellar-sdk').xdr.SorobanAuthorizationEntry,
        options: unknown,
    ) => Promise<import('@stellar/stellar-sdk').xdr.SorobanAuthorizationEntry>;
}
