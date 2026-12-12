import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPendingFirstPrf, setPendingFirstPrf, takePendingFirstPrf } from './pendingSetup';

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
});
