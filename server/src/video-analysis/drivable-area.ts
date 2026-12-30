// Outlines the drivable area of a road mask and steadies it over time.

import type { RoadMasks } from "./lanes.js";
import type { AnalysisPoint } from "./types.js";

/** Rows of the outline from near to far, in shares of the frame. */
export interface AreaOutline {
    top: number;
    bottom: number;
    left: number[];
    right: number[];
}

const ROWS = 10;
const MIN_PROB = 0.5;
/** Gaps up to this share of the width, such as lane paint, do not split the area. */
const BRIDGE = 0.04;
/** Smaller or flatter areas are noise. */
const MIN_SHARE = 0.02;
const MIN_SPAN = 0.06;
/** A row this narrow ends the area. */
const MIN_ROW = 0.02;
const MIN_RUN = 3;

interface Span {
    left: number;
    right: number;
}

function spansOf(masks: RoadMasks, row: number): Span[] {
    const { width, drivable } = masks;
    const spans: Span[] = [];
    const bridge = width * BRIDGE;
    for (let x = 0; x < width; x += 1) {
        if (drivable[row * width + x]! <= MIN_PROB) continue;
        const last = spans[spans.length - 1];
        if (last && x - last.right <= bridge) last.right = x + 1;
        else spans.push({ left: x, right: x + 1 });
    }
    return spans.filter((s) => s.right - s.left >= width * MIN_ROW);
}

/** The connected area in front of the camera, or null when there is too little of it. */
export function outlineOf(masks: RoadMasks): AreaOutline | null {
    const { width, height } = masks;
    const step = Math.max(1, Math.round(height / 180));
    const rows: { y: number; spans: Span[] }[] = [];
    for (let y = height - 1; y >= height * 0.3; y -= step) rows.push({ y, spans: spansOf(masks, y) });

    // Start low in the frame with the span nearest the middle.
    const offCenter = (s: Span) => Math.max(0, s.left - width / 2, width / 2 - s.right);
    const start = rows.findIndex(({ spans }) =>
        spans.some((s) => offCenter(s) < width * 0.15 && s.right - s.left > width * 0.1),
    );
    if (start < 0) return null;

    const traced: (Span & { y: number })[] = [];
    let missed = 0;
    let area = 0;
    for (const { y, spans } of rows.slice(start)) {
        const prev = traced[traced.length - 1];
        let best: Span | null = null;
        let bestFit = 0;
        for (const s of spans) {
            const fit = prev ? Math.min(s.right, prev.right) - Math.max(s.left, prev.left) : width - offCenter(s);
            if (fit > bestFit) {
                bestFit = fit;
                best = s;
            }
        }
        if (!best) {
            missed += step;
            if (missed > height * 0.02) break;
            continue;
        }
        missed = 0;
        traced.push({ ...best, y });
        area += ((best.right - best.left) * step) / (width * height);
    }
    if (traced.length < 2 || area < MIN_SHARE) return null;
    const bottom = traced[0]!.y / height;
    const top = traced[traced.length - 1]!.y / height;
    if (bottom - top < MIN_SPAN) return null;

    const outline: AreaOutline = { top, bottom, left: [], right: [] };
    const reach = (bottom - top) / (ROWS - 1) / 2;
    for (let i = 0; i < ROWS; i += 1) {
        const y = bottom + ((top - bottom) * i) / (ROWS - 1);
        const near = traced.filter((t) => Math.abs(t.y / height - y) <= reach);
        const dist = (t: { y: number }) => Math.abs(t.y / height - y);
        const band = near.length > 0 ? near : [traced.reduce((p, q) => (dist(q) < dist(p) ? q : p))];
        outline.left.push(middle(band.map((t) => t.left)) / width);
        outline.right.push(middle(band.map((t) => t.right)) / width);
    }
    return outline;
}

function middle(values: number[]): number {
    return values.sort((a, b) => a - b)[values.length >> 1]!;
}

function mixed(parts: readonly AreaOutline[], weights: readonly number[]): AreaOutline {
    const total = weights.reduce((sum, w) => sum + w, 0);
    const mean = (of: (o: AreaOutline) => number) => parts.reduce((sum, o, i) => sum + of(o) * weights[i]!, 0) / total;
    return {
        top: mean((o) => o.top),
        bottom: mean((o) => o.bottom),
        left: Array.from({ length: ROWS }, (_, i) => mean((o) => o.left[i]!)),
        right: Array.from({ length: ROWS }, (_, i) => mean((o) => o.right[i]!)),
    };
}

/** Fills single missing outlines, drops brief ones and evens out the rest. */
export function steadyOutlines(outlines: readonly (AreaOutline | null)[]): (AreaOutline | null)[] {
    const filled = outlines.map((o, i) => {
        const before = outlines[i - 1];
        const after = outlines[i + 1];
        return o ?? (before && after ? mixed([before, after], [1, 1]) : null);
    });
    const out: (AreaOutline | null)[] = filled.map(() => null);
    for (let start = 0; start < filled.length; start += 1) {
        if (!filled[start]) continue;
        let end = start;
        while (filled[end + 1]) end += 1;
        if (end - start + 1 >= MIN_RUN) {
            for (let i = start; i <= end; i += 1) {
                const around = [i - 1, i, i + 1].filter((k) => k >= start && k <= end);
                out[i] = mixed(
                    around.map((k) => filled[k]!),
                    around.map((k) => (k === i ? 2 : 1)),
                );
            }
        }
        start = end;
    }
    return out;
}

/** Up the left edge and down the right one. */
export function areaPoints(outline: AreaOutline, width: number, height: number): AnalysisPoint[] {
    const at = (x: number, i: number): AnalysisPoint => {
        const y = outline.bottom + ((outline.top - outline.bottom) * i) / (ROWS - 1);
        return [Math.round(x * width), Math.round(y * height)];
    };
    return [...outline.left.map(at), ...outline.right.map(at).reverse()];
}
