// Turns a lane-marking mask into single lines and tells solid from dashed.

import { medianOf } from "../following-distance/plate-scale.js";
import type { Rect, RgbImage } from "./image.js";
import type { LaneStyle } from "./types.js";

/** Probabilities per pixel of a `width` by `height` view of the whole frame. */
export interface RoadMasks {
    width: number;
    height: number;
    line: Float32Array;
    drivable: Float32Array;
}

/** A marking in shares of the frame: x(y) = a + b*y + c*y*y between `top` and `bottom`. */
export interface LaneLine {
    a: number;
    b: number;
    c: number;
    top: number;
    bottom: number;
    confidence: number;
    style: LaneStyle | null;
}

export interface RoadScene {
    lines: LaneLine[];
    /** Row of the horizon in shares of the frame height. */
    horizon: number | null;
    /** Whether a point, in shares of the frame, lies on the drivable area. */
    isDrivable: (x: number, y: number) => boolean;
}

const MIN_PROB = 0.5;
const MAX_LINES = 6;
/** Shortest line, in shares of the frame height. */
const MIN_SPAN = 0.08;
const MIN_CONTRAST = 14;

interface Sample {
    x: number;
    y: number;
    p: number;
}

interface Piece {
    samples: Sample[];
}

export function xAt(line: Pick<LaneLine, "a" | "b" | "c">, y: number): number {
    return line.a + (line.b + line.c * y) * y;
}

export function readRoadScene(masks: RoadMasks, image: RgbImage, occluders: readonly Rect[] = []): RoadScene {
    const { width, height, drivable } = masks;
    const isDrivable = (x: number, y: number): boolean => {
        const col = Math.floor(x * width);
        const row = Math.floor(y * height);
        return col >= 0 && row >= 0 && col < width && row < height && drivable[row * width + col]! > MIN_PROB;
    };
    const pieces = joinPieces(tracePieces(masks), height);
    const fitted: LaneLine[] = [];
    for (const piece of pieces) {
        const line = fitLine(piece, width, height);
        if (line) fitted.push(line);
    }
    fitted.sort((p, q) => q.bottom - q.top - (p.bottom - p.top));
    const lines: LaneLine[] = [];
    for (const line of fitted) {
        if (lines.length >= MAX_LINES) break;
        if (!lines.some((other) => isSameLine(other, line))) lines.push(line);
    }
    const horizon = horizonOf(lines);
    for (const line of lines) {
        extendToPaint(line, image, horizon);
        line.style = styleOf(line, image, horizon, occluders);
    }
    return { lines, horizon, isDrivable };
}

function isSameLine(p: LaneLine, q: LaneLine): boolean {
    const top = Math.max(p.top, q.top);
    const bottom = Math.min(p.bottom, q.bottom);
    const y = bottom > top ? (top + bottom) / 2 : (p.top + p.bottom) / 2;
    return Math.abs(xAt(p, y) - xAt(q, y)) < 0.04;
}

/** Links runs of marked pixels from the bottom row upward. */
function tracePieces(masks: RoadMasks): Piece[] {
    const { width, height, line } = masks;
    const pieces: Piece[] = [];
    let open: Piece[] = [];
    const maxGap = Math.max(3, Math.round(height * 0.015));
    for (let y = height - 1; y >= height * 0.3; y -= 1) {
        open = open.filter((piece) => last(piece).y - y <= maxGap);
        const taken = new Set<Piece>();
        for (let x = 0; x < width; x += 1) {
            if (line[y * width + x]! <= MIN_PROB) continue;
            const start = x;
            let sum = 0;
            let weight = 0;
            while (x < width && line[y * width + x]! > MIN_PROB) {
                const p = line[y * width + x]!;
                sum += x * p;
                weight += p;
                x += 1;
            }
            const run = x - start;
            // Long runs are crosswise markings.
            if (run > width * 0.12) continue;
            const sample = { x: sum / weight, y, p: weight / run };
            let best: Piece | null = null;
            let bestGap = Math.max(4, run) + width * 0.006;
            for (const piece of open) {
                if (taken.has(piece)) continue;
                const end = last(piece);
                const back = piece.samples[Math.max(0, piece.samples.length - 12)]!;
                const slope = back.y - end.y >= 4 ? (end.x - back.x) / (back.y - end.y) : 0;
                const gap = Math.abs(end.x + slope * (end.y - y) - sample.x);
                if (gap < bestGap) {
                    bestGap = gap;
                    best = piece;
                }
            }
            if (best) {
                best.samples.push(sample);
                taken.add(best);
            } else {
                const piece = { samples: [sample] };
                pieces.push(piece);
                open.push(piece);
                taken.add(piece);
            }
        }
    }
    return pieces.filter((piece) => piece.samples.length >= 5);
}

function last(piece: Piece): Sample {
    return piece.samples[piece.samples.length - 1]!;
}

function span(piece: Piece): number {
    return piece.samples[0]!.y - last(piece).y;
}

/** x per row, measured over the `count` samples at one end. */
function slopeAt(piece: Piece, isFarEnd: boolean): number {
    const n = Math.min(piece.samples.length, 25);
    const part = isFarEnd ? piece.samples.slice(-n) : piece.samples.slice(0, n);
    return straight(part).a;
}

function straight(samples: readonly Sample[]): { a: number; b: number } {
    let my = 0;
    let mx = 0;
    for (const s of samples) {
        my += s.y / samples.length;
        mx += s.x / samples.length;
    }
    let num = 0;
    let den = 0;
    for (const s of samples) {
        num += (s.y - my) * (s.x - mx);
        den += (s.y - my) ** 2;
    }
    const a = den > 0 ? num / den : 0;
    return { a, b: mx - a * my };
}

/** Joins the dashes of one line. */
function joinPieces(input: Piece[], height: number): Piece[] {
    const pieces = [...input].sort((p, q) => q.samples[0]!.y - p.samples[0]!.y);
    for (let i = 0; i < pieces.length; i += 1) {
        const near = pieces[i]!;
        let best = -1;
        let bestCost = Number.POSITIVE_INFINITY;
        for (let j = 0; j < pieces.length; j += 1) {
            const far = pieces[j]!;
            if (far === near) continue;
            const gap = last(near).y - far.samples[0]!.y;
            if (gap < -2 || gap > height * 0.12) continue;
            const s1 = slopeAt(near, true);
            const s2 = slopeAt(far, false);
            if (Math.abs(Math.atan(s1) - Math.atan(s2)) > 0.3) continue;
            const lead = span(near) >= span(far) ? s1 : s2;
            const miss = Math.abs(last(near).x + lead * -gap - far.samples[0]!.x);
            if (miss > 5 + Math.max(0, gap) * 0.25) continue;
            const cost = miss + gap * 0.2;
            if (cost < bestCost) {
                bestCost = cost;
                best = j;
            }
        }
        if (best < 0) continue;
        near.samples.push(...pieces[best]!.samples.filter((s) => s.y < last(near).y));
        pieces.splice(best, 1);
        i = -1;
    }
    return pieces;
}

function fitLine(piece: Piece, width: number, height: number): LaneLine | null {
    const samples = piece.samples.map((s) => ({ x: s.x / width, y: s.y / height, p: s.p }));
    const bottom = samples[0]!.y;
    const top = samples[samples.length - 1]!.y;
    if (bottom - top < MIN_SPAN) return null;
    const flat = straight(samples);
    // Nearly level lines cross the road.
    if (Math.abs((flat.a * width) / height) > 7) return null;
    let fit = { a: flat.b, b: flat.a, c: 0 };
    if (bottom - top > 0.15) {
        const curve = quadratic(samples);
        // A strong bend follows two different markings.
        if (curve && Math.abs(curve.c) * ((bottom - top) / 2) ** 2 < 0.06) fit = curve;
    }
    const error = samples.reduce((sum, s) => sum + Math.abs(xAt(fit, s.y) - s.x), 0) / samples.length;
    if (error > 0.015) return null;
    const confidence = samples.reduce((sum, s) => sum + s.p, 0) / samples.length;
    return { ...fit, top, bottom, confidence, style: null };
}

function quadratic(samples: readonly Sample[]): { a: number; b: number; c: number } | null {
    const mid = samples.reduce((sum, s) => sum + s.y, 0) / samples.length;
    const m = [0, 1, 2].map(() => [0, 0, 0, 0]);
    for (const s of samples) {
        const t = s.y - mid;
        const v = [1, t, t * t];
        for (let i = 0; i < 3; i += 1) {
            for (let j = 0; j < 3; j += 1) m[i]![j]! += v[i]! * v[j]!;
            m[i]![3]! += v[i]! * s.x;
        }
    }
    for (let i = 0; i < 3; i += 1) {
        const pivot = m[i]![i]!;
        if (Math.abs(pivot) < 1e-12) return null;
        for (let j = i; j < 4; j += 1) m[i]![j]! /= pivot;
        for (let k = 0; k < 3; k += 1) {
            if (k === i) continue;
            const f = m[k]![i]!;
            for (let j = i; j < 4; j += 1) m[k]![j]! -= f * m[i]![j]!;
        }
    }
    const [a, b, c] = [m[0]![3]!, m[1]![3]!, m[2]![3]!];
    return { a: a - b * mid + c * mid * mid, b: b - 2 * c * mid, c };
}

/** Where lines on both sides of the road meet. */
function horizonOf(lines: readonly LaneLine[]): number | null {
    const chords = lines.map((line) => {
        const slope = (xAt(line, line.bottom) - xAt(line, line.top)) / (line.bottom - line.top);
        return { slope, x0: xAt(line, line.top) - slope * line.top, top: line.top };
    });
    const rows: number[] = [];
    for (const p of chords) {
        for (const q of chords) {
            if (!(p.slope < -0.2 && q.slope > 0.2)) continue;
            const y = (q.x0 - p.x0) / (p.slope - q.slope);
            const x = p.x0 + p.slope * y;
            if (y > 0.2 && y < 0.8 && y <= Math.min(p.top, q.top) + 0.03 && x > 0.15 && x < 0.85) rows.push(y);
        }
    }
    return rows.length > 0 ? medianOf(rows) : null;
}

function luma(image: RgbImage, x: number, y: number): number {
    const i = (y * image.width + x) * 3;
    return 0.299 * image.data[i]! + 0.587 * image.data[i + 1]! + 0.114 * image.data[i + 2]!;
}

/** How much brighter the paint on the line is than the road on both sides. Null outside the frame. */
function contrastAt(line: LaneLine, image: RgbImage, row: number, depth: number): number | null {
    const center = Math.round(xAt(line, row / image.height) * image.width);
    // Width of a marking in pixels grows with the distance below the horizon.
    const half = Math.max(2, Math.round(depth * image.height * 0.09));
    const reach = half * 3;
    if (center - reach < 0 || center + reach >= image.width) return null;
    let peak = 0;
    for (let x = center - half; x <= center + half; x += 1) peak = Math.max(peak, luma(image, x, row));
    let left = 0;
    let right = 0;
    let n = 0;
    for (let d = Math.round(half * 2); d <= reach; d += 1) {
        left += luma(image, center - d, row);
        right += luma(image, center + d, row);
        n += 1;
    }
    return peak - Math.max(left, right) / n;
}

/** Follows a line a little further down while its paint continues. */
function extendToPaint(line: LaneLine, image: RgbImage, horizon: number | null): void {
    if (horizon === null) return;
    const limit = Math.min(image.height - 1, Math.round((line.bottom + 0.1) * image.height));
    let end = Math.round(line.bottom * image.height);
    for (let row = end + 1; row <= limit; row += 1) {
        const contrast = contrastAt(line, image, row, row / image.height - horizon);
        if (contrast === null) break;
        if (contrast >= MIN_CONTRAST * 1.5) end = row;
        else if (row - end > image.height * 0.01) break;
    }
    line.bottom = Math.max(line.bottom, end / image.height);
}

/**
 * Reads the pattern of the paint along the line. Dashes show as alternating
 * bright and plain stretches; a solid line stays bright throughout.
 */
export function styleOf(
    line: LaneLine,
    image: RgbImage,
    horizon: number | null,
    occluders: readonly Rect[] = [],
): LaneStyle | null {
    const h0 = horizon ?? Math.max(0.2, line.top - 0.08);
    const profile: { depth: number; contrast: number }[] = [];
    let hidden = 0;
    for (let row = Math.round(line.bottom * image.height); row >= line.top * image.height; row -= 1) {
        const y = row / image.height;
        const below = y - h0;
        if (below < 0.06 || row >= image.height) continue;
        const x = xAt(line, y) * image.width;
        if (occluders.some((o) => x > o.x && x < o.x + o.w && row > o.y && row < o.y + o.h)) {
            hidden += 1;
            continue;
        }
        const contrast = contrastAt(line, image, row, below);
        if (contrast !== null) profile.push({ depth: 1 / below, contrast });
    }
    if (profile.length < image.height * 0.06 || hidden > profile.length * 0.25) return null;
    const sorted = profile.map((p) => p.contrast).sort((p, q) => p - q);
    const strong = sorted[Math.floor(sorted.length * 0.85)]!;
    if (strong < MIN_CONTRAST) return null;
    const threshold = Math.max(MIN_CONTRAST * 0.6, strong * 0.4);
    const total = profile[profile.length - 1]!.depth - profile[0]!.depth;
    if (total <= 0) return null;

    const runs: { isPaint: boolean; length: number }[] = [];
    for (let i = 0; i < profile.length - 1; i += 1) {
        const isPaint = profile[i]!.contrast >= threshold;
        const length = (profile[i + 1]!.depth - profile[i]!.depth) / total;
        const run = runs[runs.length - 1];
        if (run?.isPaint === isPaint) run.length += length;
        else runs.push({ isPaint, length });
    }
    const merged: typeof runs = [];
    for (const run of runs) {
        const prev = merged[merged.length - 1];
        if (prev && (run.length < 0.04 || prev.isPaint === run.isPaint)) prev.length += run.length;
        else merged.push({ ...run });
    }
    const painted = merged.reduce((sum, run) => sum + (run.isPaint ? run.length : 0), 0);
    const innerGaps = merged.filter((run, i) => !run.isPaint && i > 0 && i < merged.length - 1 && run.length >= 0.08);
    const dashes = merged.filter((run) => run.isPaint && run.length >= 0.05);
    const longest = Math.max(0, ...dashes.map((run) => run.length));
    if (painted >= 0.85 && innerGaps.length === 0 && total >= 2.5) return "solid";
    if (innerGaps.length >= 1 && dashes.length >= 2 && painted >= 0.15 && painted <= 0.75 && longest <= 0.6) {
        return "dashed";
    }
    return null;
}
