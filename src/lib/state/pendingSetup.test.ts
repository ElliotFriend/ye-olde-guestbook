import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearOnPagehide,
    clearPendingFirstPrf,
    handOffSignupPrf,
    setPendingFirstPrf,
    takePendingFirstPrf,
} from './pendingSetup';

const A = 'CA';
const B = 'CB';

const prf = (fill: number) => new Uint8Array(32).fill(fill);
const isZero = (bytes: Uint8Array) => bytes.every((b) => b === 0);

describe('pendingSetup', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        clearPendingFirstPrf();
        vi.useRealTimers();
    });

    it('take returns it once', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        expect(takePendingFirstPrf(A)).toBe(value);
        expect(isZero(value)).toBe(false);
        expect(takePendingFirstPrf(A)).toBeNull();
    });

    it('take for another contract returns null and zeroes it', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        expect(takePendingFirstPrf(B)).toBeNull();
        expect(isZero(value)).toBe(true);
        expect(takePendingFirstPrf(A)).toBeNull();
    });

    it('a newer value zeroes the older one', () => {
        const older = prf(7);
        const newer = prf(9);
        setPendingFirstPrf(A, older);
        setPendingFirstPrf(B, newer);
        expect(isZero(older)).toBe(true);
        expect(takePendingFirstPrf(A)).toBeNull();
        expect(isZero(newer)).toBe(true);
    });

    it('a newer value for the same contract replaces the older one', () => {
        const older = prf(7);
        const newer = prf(9);
        setPendingFirstPrf(A, older);
        setPendingFirstPrf(A, newer);
        expect(isZero(older)).toBe(true);
        expect(takePendingFirstPrf(A)).toBe(newer);
        expect(isZero(newer)).toBe(false);
    });

    it('an untaken value is zeroed after 120 seconds', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        vi.advanceTimersByTime(119_999);
        expect(isZero(value)).toBe(false);
        vi.advanceTimersByTime(1);
        expect(isZero(value)).toBe(true);
        expect(takePendingFirstPrf(A)).toBeNull();
    });

    it('a taken value is not zeroed by the timer', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        expect(takePendingFirstPrf(A)).toBe(value);
        vi.advanceTimersByTime(120_000);
        expect(isZero(value)).toBe(false);
    });

    it('clear zeroes it', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        clearPendingFirstPrf();
        expect(isZero(value)).toBe(true);
        expect(takePendingFirstPrf(A)).toBeNull();
    });

    it('an untaken value is gone once 120 seconds of wall-clock time pass, even if the timer has not fired', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        // A frozen (back-forward cache) or throttled timer: the clock moves, the timer doesn't.
        vi.setSystemTime(Date.now() + 120_000);
        expect(takePendingFirstPrf(A)).toBeNull();
        expect(isZero(value)).toBe(true);
    });

    it('a value taken just before it expires is returned', () => {
        const value = prf(7);
        setPendingFirstPrf(A, value);
        vi.setSystemTime(Date.now() + 119_999);
        expect(takePendingFirstPrf(A)).toBe(value);
        expect(isZero(value)).toBe(false);
    });

    it('pagehide zeroes it', () => {
        const target = new EventTarget();
        clearOnPagehide(target);
        const value = prf(7);
        setPendingFirstPrf(A, value);
        target.dispatchEvent(new Event('pagehide'));
        expect(isZero(value)).toBe(true);
        expect(takePendingFirstPrf(A)).toBeNull();
    });

    describe('handOffSignupPrf', () => {
        it('holds it when the kit is still connected to the new account', () => {
            const value = prf(7);
            expect(handOffSignupPrf(A, value, A)).toBe(true);
            expect(takePendingFirstPrf(A)).toBe(value);
            expect(isZero(value)).toBe(false);
        });

        it('zeroes it when the session ended before the hand-off', () => {
            const value = prf(7);
            expect(handOffSignupPrf(A, value, undefined)).toBe(false);
            expect(isZero(value)).toBe(true);
            expect(takePendingFirstPrf(A)).toBeNull();
        });

        it("zeroes it and keeps another signup's value when the kit holds another account", () => {
            const other = prf(9);
            setPendingFirstPrf(B, other);
            const value = prf(7);
            expect(handOffSignupPrf(A, value, B)).toBe(false);
            expect(isZero(value)).toBe(true);
            expect(takePendingFirstPrf(B)).toBe(other);
            expect(isZero(other)).toBe(false);
        });
    });
});
