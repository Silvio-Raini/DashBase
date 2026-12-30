import type { Rect } from "./image.js";
import type { PlateBoxSample } from "./types.js";

/**
 * Limits within which the player moves a box from one sample to the next.
 * They match MAX_BRIDGE_* in src/cloud/plate-hit.ts.
 */
const MAX_BRIDGE_SEC = 2.5;
const MAX_BRIDGE_SHIFT = 1.5;
const MAX_BRIDGE_GROWTH = 1.6;

/** Kept samples stay well inside those limits. */
const KEEP_SEC = 1;
const KEEP_SHIFT = 1;
const KEEP_GROWTH = 1.3;
/** Largest error of the simplified path, in plate widths. */
const TOLERANCE = 0.08;
const MAX_TOLERANCE = 0.4;
const SOFT_MAX_HISTORY = 400;

/** Distance between two box centers in widths of the larger box. */
export function shiftOf(a: Rect, b: Rect): number {
    return Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2)) / Math.max(a.w, b.w);
}

export function growthOf(a: Rect, b: Rect): number {
    return Math.max(a.w / b.w, b.w / a.w);
}

/** True when a straight move between two samples can stand for the plate's path. */
export function canBridge(a: PlateBoxSample, b: PlateBoxSample): boolean {
    return b.t - a.t <= MAX_BRIDGE_SEC && shiftOf(a, b) <= MAX_BRIDGE_SHIFT && growthOf(a, b) <= MAX_BRIDGE_GROWTH;
}

export function mixBox(a: Rect, b: Rect, share: number): Rect {
    const mix = (from: number, to: number) => from + (to - from) * share;
    return { x: mix(a.x, b.x), y: mix(a.y, b.y), w: mix(a.w, b.w), h: mix(a.h, b.h) };
}

/**
 * Drops samples the player restores by moving straight between their
 * neighbours. Fast or curving motion keeps more samples than a steady plate.
 */
export function simplifyHistory(history: readonly PlateBoxSample[]): PlateBoxSample[] {
    let tolerance = TOLERANCE;
    let kept = simplify(history, tolerance, false);
    while (kept.length > SOFT_MAX_HISTORY && tolerance < MAX_TOLERANCE) {
        tolerance *= 2;
        kept = simplify(history, tolerance, true);
    }
    return kept.map(({ t, x, y, w, h }) => ({
        t: Math.round(t * 1000) / 1000,
        x: round(x),
        y: round(y),
        w: round(w),
        h: round(h),
    }));
}

function simplify(history: readonly PlateBoxSample[], tolerance: number, isLong: boolean): PlateBoxSample[] {
    if (history.length <= 2) return [...history];
    const maxSec = isLong ? MAX_BRIDGE_SEC - 0.1 : KEEP_SEC;
    const maxShift = isLong ? MAX_BRIDGE_SHIFT - 0.1 : KEEP_SHIFT;
    const maxGrowth = isLong ? MAX_BRIDGE_GROWTH - 0.1 : KEEP_GROWTH;
    const kept = [history[0]!];
    let from = 0;
    while (from < history.length - 1) {
        const start = history[from]!;
        let to = from + 1;
        while (to + 1 < history.length) {
            const end = history[to + 1]!;
            const span = end.t - start.t;
            if (!canBridge(history[to]!, end)) break;
            if (span > maxSec || shiftOf(start, end) > maxShift || growthOf(start, end) > maxGrowth) break;
            if (!isStraight(history, from, to + 1, tolerance)) break;
            to += 1;
        }
        kept.push(history[to]!);
        from = to;
    }
    return kept;
}

function isStraight(history: readonly PlateBoxSample[], from: number, to: number, tolerance: number): boolean {
    const start = history[from]!;
    const end = history[to]!;
    for (let i = from + 1; i < to; i += 1) {
        const sample = history[i]!;
        const guess = mixBox(start, end, (sample.t - start.t) / (end.t - start.t));
        const error = Math.max(
            Math.abs(guess.x - sample.x),
            Math.abs(guess.y - sample.y),
            Math.abs(guess.x + guess.w - (sample.x + sample.w)),
            Math.abs(guess.y + guess.h - (sample.y + sample.h)),
        );
        if (error > tolerance * sample.w) return false;
    }
    return true;
}

function round(value: number): number {
    return Math.round(value * 10) / 10;
}
