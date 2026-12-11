// The ML-DSA cosigner only works with our patch of smart-account-kit, which
// keeps the `cosignAuthEntry` option. An unpatched kit (for example a stale
// Vite dependency cache) drops it silently and would sign with the passkey
// alone, so check at startup. The kit declares the field private, so it is
// read by name; the patch stores it on the instance in the constructor.

/**
 * @param kit - A constructed SmartAccountKit
 * @param cosignAuthEntry - The hook it was constructed with
 * @throws If the kit did not retain the hook, meaning the patch is not applied
 */
export function assertKitPatched(kit: object, cosignAuthEntry: unknown): void {
    if (Reflect.get(kit, 'cosignAuthEntry') !== cosignAuthEntry) {
        throw new Error(
            "smart-account-kit is missing the guestbook cosignAuthEntry patch, so post-quantum signing would be skipped. Run `pnpm install`, and restart `pnpm dev --force` to clear Vite's cached kit.",
        );
    }
}
