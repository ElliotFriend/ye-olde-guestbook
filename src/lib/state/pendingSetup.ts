// Hands signup's PRF output (from the passkey's create()) to the setup wizard,
// where it counts as the first of the two derivations. It is secret, so it
// lives only in this module's memory: never reactive state, storage, or the
// URL. A pending value is zeroed when it is taken for another account, when a
// newer one replaces it, once PENDING_TTL_MS of wall-clock time has passed
// (checked on take, and by a timer that a frozen or throttled page may delay),
// on clear, on pagehide, and on logout (UserState wires walletDisconnected to
// clearPendingFirstPrf). Signup hands it over only while the kit is still
// connected to the new account (handOffSignupPrf).

const PENDING_TTL_MS = 120_000;

let pending: {
    contractId: string;
    prf: Uint8Array;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
} | null = null;

/** Hold `prf` for `contractId`. Takes ownership of the buffer. */
export function setPendingFirstPrf(contractId: string, prf: Uint8Array): void {
    clearPendingFirstPrf();
    pending = {
        contractId,
        prf,
        expiresAt: Date.now() + PENDING_TTL_MS,
        timer: setTimeout(clearPendingFirstPrf, PENDING_TTL_MS),
    };
}

/**
 * Hold signup's `prf` for `contractId` only if the kit is still connected to
 * it (`connectedContractId`). A session that ended (or switched) while signup
 * ran gets nothing: the output is zeroed, any other pending value is left
 * alone, and false is returned. Takes ownership of the buffer either way.
 */
export function handOffSignupPrf(
    contractId: string,
    prf: Uint8Array,
    connectedContractId: string | null | undefined,
): boolean {
    if (connectedContractId !== contractId) {
        prf.fill(0);
        return false;
    }
    setPendingFirstPrf(contractId, prf);
    return true;
}

/**
 * The pending PRF output for `contractId`, once; the caller owns it and must
 * zero it. A value held for another account, or past its expiry, is zeroed
 * and null returned.
 */
export function takePendingFirstPrf(contractId: string): Uint8Array | null {
    if (!pending) return null;
    const { contractId: heldFor, prf, expiresAt, timer } = pending;
    pending = null;
    clearTimeout(timer);
    if (heldFor !== contractId || Date.now() >= expiresAt) {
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

/** Zero any pending value when `target` (the window) fires pagehide. */
export function clearOnPagehide(target: EventTarget): void {
    target.addEventListener('pagehide', clearPendingFirstPrf);
}

if (typeof window !== 'undefined') clearOnPagehide(window);
