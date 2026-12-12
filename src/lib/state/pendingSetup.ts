// Hands signup's PRF output (from the passkey's create()) to the setup wizard,
// where it counts as the first of the two derivations. It is secret, so it
// lives only in this module's memory: never reactive state, storage, or the
// URL. A pending value is zeroed when it is taken for another account, when a
// newer one replaces it, after PENDING_TTL_MS, on clear, and on logout
// (UserState wires walletDisconnected to clearPendingFirstPrf).

const PENDING_TTL_MS = 120_000;

let pending: {
    contractId: string;
    prf: Uint8Array;
    timer: ReturnType<typeof setTimeout>;
} | null = null;

/** Hold `prf` for `contractId`. Takes ownership of the buffer. */
export function setPendingFirstPrf(contractId: string, prf: Uint8Array): void {
    clearPendingFirstPrf();
    pending = { contractId, prf, timer: setTimeout(clearPendingFirstPrf, PENDING_TTL_MS) };
}

/**
 * The pending PRF output for `contractId`, once; the caller owns it and must
 * zero it. A value held for another account is zeroed and null returned.
 */
export function takePendingFirstPrf(contractId: string): Uint8Array | null {
    if (!pending) return null;
    const { contractId: heldFor, prf, timer } = pending;
    pending = null;
    clearTimeout(timer);
    if (heldFor !== contractId) {
        prf.fill(0);
        return null;
    }
    return prf;
}

/** Zero and drop any pending value. */
export function clearPendingFirstPrf(): void {
    if (!pending) return;
    const { prf, timer } = pending;
    pending = null;
    clearTimeout(timer);
    prf.fill(0);
}
