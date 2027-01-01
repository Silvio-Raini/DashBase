// Finds stop lines and yield lines: paint across the road, which the lane
// reader leaves out because its runs are too long for a lane line.

import type { Rect, RgbImage } from "./image.js";
import type { RoadMasks } from "./lanes.js";
import type { YieldLineType } from "./types.js";

/** A line across the road in one frame, in pixels of that frame. */
export interface CrossLine {
    kind: "stop" | "yield";
    /** Dashes or shark teeth. Only for yield lines. */
    type?: YieldLineType;
    x0: number;
    x1: number;
    /** Row of the line at `x0` and at `x1`. */
    y0: number;
    y1: number;
    confidence: number;
}

interface Run {
    x0: number;
    x1: number;
    y: number;
}

const MIN_LUMA = 108;
const MAX_SAT = 58;
const RIDGE = 16;

/**
 * Looks for white paint lying across the road below the horizon. A solid bar
 * is a stop line; a row of short bars or triangles is a yield line. Zebra
 * stripes stay long in the direction of travel and are left out.
 */
export function findCrossLines(
    image: RgbImage,
    masks: RoadMasks,
    horizon: number | null,
    occluders: readonly Rect[] = [],
): CrossLine[] {
    const { width, height } = image;
    const luma = lumaOf(image);
    // A stop line can sit close under a high horizon reading, so the search starts early.
    const top = Math.round(Math.max(0.38, Math.min(horizon ?? 0.42, 0.48)) * height);
    const bottom = height - Math.max(6, Math.round(height * 0.03));
    const solids: Run[] = [];
    const dashes: Run[] = [];
    for (let y = top; y < bottom; y += 1) {
        const ridge = ridgeRuns(image, luma, masks, y, occluders);
        for (const run of ridge) {
            const span = run.x1 - run.x0;
            if (
                span >= width * 0.06 &&
                span <= width * 0.85 &&
                isThin(luma, width, run) &&
                slopeOf(luma, width, run) <= 0.2
            ) {
                if (overlapsDrive(run, width)) solids.push(run);
            } else if (span >= 3 && span <= width * 0.09 && isThin(luma, width, run)) {
                dashes.push(run);
            }
        }
    }
    const stops = joinStops(mergeSolids(solids, height), width);
    const yields = mergeYields(growYields(luma, chainYields(luma, dashes, width), dashes, width)).filter(
        (line) =>
            !stops.some((stop) => Math.abs(stop.y - line.y0) <= 6 && stop.x1 - stop.x0 > (line.x1 - line.x0) * 0.6) &&
            !zebraBand(luma, width, line),
    );
    // A zebra sits as several parallel bars. Drop a stop line that shares the
    // frame with two or more other solid bars of similar length.
    const keptStops = stops.filter((line) => {
        const parallel = stops.filter((other) => other !== line && Math.abs(other.y - line.y) < height * 0.08).length;
        return parallel < 2 && !looksLikeZebra(luma, width, line);
    });
    return [...keptStops.map((run) => toLine(run)), ...yields];
}

function lumaOf(image: RgbImage): Float32Array {
    const { data, width, height } = image;
    const luma = new Float32Array(width * height);
    for (let i = 0, p = 0; i < luma.length; i += 1, p += 3) {
        luma[i] = 0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!;
    }
    return luma;
}

function ridgeRuns(
    image: RgbImage,
    luma: Float32Array,
    masks: RoadMasks,
    y: number,
    occluders: readonly Rect[],
): Run[] {
    const { width, height, data } = image;
    const runs: Run[] = [];
    let start = -1;
    for (let x = 0; x <= width; x += 1) {
        const on =
            x < width &&
            isRidge(data, luma, width, height, x, y) &&
            nearRoad(masks, x, y, width, height) &&
            !hidden(occluders, x, y);
        if (on && start < 0) start = x;
        if (!on && start >= 0) {
            if (x - start >= 3) runs.push({ x0: start, x1: x, y });
            start = -1;
        }
    }
    return runs;
}

function isRidge(data: Uint8Array, luma: Float32Array, width: number, height: number, x: number, y: number): boolean {
    const i = y * width + x;
    const v = luma[i]!;
    if (v < MIN_LUMA) return false;
    const p = i * 3;
    const sat = Math.max(data[p]!, data[p + 1]!, data[p + 2]!) - Math.min(data[p]!, data[p + 1]!, data[p + 2]!);
    if (sat > MAX_SAT) return false;
    const up = luma[Math.max(0, y - 4) * width + x]!;
    const down = luma[Math.min(height - 1, y + 4) * width + x]!;
    return v - Math.min(up, down) >= RIDGE && v >= up - 2 && v >= down - 2;
}

function nearRoad(masks: RoadMasks, x: number, y: number, width: number, height: number): boolean {
    const col = Math.min(masks.width - 1, Math.floor((x * masks.width) / width));
    const row = Math.min(masks.height - 1, Math.floor((y * masks.height) / height));
    for (let r = Math.max(0, row - 2); r <= Math.min(masks.height - 1, row + 3); r += 1) {
        if (masks.drivable[r * masks.width + col]! > 0.4) return true;
    }
    return false;
}

function hidden(occluders: readonly Rect[], x: number, y: number): boolean {
    return occluders.some((o) => x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h);
}

/** A stop line or a yield dash is only a few pixels thick. A zebra bar is long. */
function isThin(luma: Float32Array, width: number, run: Run): boolean {
    // Near the camera a yield dash is thicker than a stop line, but still shorter than a zebra bar.
    return thickness(luma, width, run) <= Math.max(12, Math.round(width * 0.022));
}

function thickness(luma: Float32Array, width: number, run: Run): number {
    const height = luma.length / width;
    let worst = 0;
    for (const share of [0.25, 0.5, 0.75]) {
        const x = Math.round(run.x0 + (run.x1 - run.x0) * share);
        const thr = luma[run.y * width + x]! - 12;
        let n = 1;
        for (let y = run.y - 1; y >= 0 && luma[y * width + x]! >= thr && n < 30; y -= 1) n += 1;
        for (let y = run.y + 1; y < height && luma[y * width + x]! >= thr && n < 30; y += 1) n += 1;
        worst = Math.max(worst, n);
    }
    return worst;
}

function slopeOf(luma: Float32Array, width: number, run: Run): number {
    const height = luma.length / width;
    const rowAt = (x: number) => {
        let best = run.y;
        let value = -1;
        for (let y = Math.max(0, run.y - 5); y <= Math.min(height - 1, run.y + 5); y += 1) {
            const v = luma[y * width + x]!;
            if (v > value) {
                value = v;
                best = y;
            }
        }
        return best;
    };
    const left = rowAt(Math.min(run.x1 - 1, run.x0 + 3));
    const right = rowAt(Math.max(run.x0, run.x1 - 4));
    return Math.abs(right - left) / Math.max(1, run.x1 - run.x0);
}

function overlapsDrive(run: Run, width: number): boolean {
    return run.x1 > width * 0.28 && run.x0 < width * 0.72;
}

function mergeSolids(runs: readonly Run[], height: number): Run[] {
    const sorted = [...runs].sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const groups: Run[][] = [];
    for (const run of sorted) {
        const group = groups.find((g) => {
            const last = g[g.length - 1]!;
            if (run.y - last.y > 3) return false;
            const overlap = Math.min(run.x1, last.x1) - Math.max(run.x0, last.x0);
            return overlap > 0.35 * Math.min(run.x1 - run.x0, last.x1 - last.x0);
        });
        if (group) group.push(run);
        else groups.push([run]);
    }
    const out: Run[] = [];
    for (const group of groups) {
        if (group.length < 1) continue;
        const best = group.reduce((a, b) => (b.x1 - b.x0 > a.x1 - a.x0 ? b : a));
        // Join pieces of the same bar that a shadow split.
        let x0 = best.x0;
        let x1 = best.x1;
        for (const run of group) {
            if (run.x0 < x0 && x0 - run.x1 < 18) x0 = run.x0;
            if (run.x1 > x1 && run.x0 - x1 < 18) x1 = run.x1;
        }
        const y = group[Math.floor(group.length / 2)]!.y;
        if (group.length >= 1 && y > height * 0.42) out.push({ x0, x1, y });
    }
    return out;
}

/** Joins pieces of one stop line that a shadow or a car split. */
function joinStops(runs: readonly Run[], width: number): Run[] {
    const sorted = [...runs].sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const out: Run[] = [];
    for (const run of sorted) {
        const prev = out.find(
            (other) => Math.abs(other.y - run.y) <= 6 && run.x0 - other.x1 < width * 0.08 && run.x0 >= other.x0 - 4,
        );
        if (prev) {
            prev.x1 = Math.max(prev.x1, run.x1);
            prev.x0 = Math.min(prev.x0, run.x0);
        } else out.push({ ...run });
    }
    return out.filter((run) => run.x1 - run.x0 >= width * 0.07);
}

function chainYields(luma: Float32Array, dashes: readonly Run[], width: number): CrossLine[] {
    const byRow = new Map<number, Run[]>();
    for (const dash of dashes) {
        const key = dash.y;
        const list = byRow.get(key) ?? [];
        list.push(dash);
        byRow.set(key, list);
    }
    const found: CrossLine[] = [];
    for (const list of byRow.values()) {
        list.sort((a, b) => a.x0 - b.x0);
        let i = 0;
        while (i < list.length) {
            let j = i;
            while (
                j + 1 < list.length &&
                list[j + 1]!.x0 - list[j]!.x1 >= 2 &&
                list[j + 1]!.x0 - list[j]!.x1 <= width * 0.11
            ) {
                j += 1;
            }
            const count = j - i + 1;
            if (count >= 5) {
                const piece = list.slice(i, j + 1);
                const widths = piece.map((run) => run.x1 - run.x0);
                const mean = widths.reduce((s, v) => s + v, 0) / widths.length;
                const left = piece[0]!.x0;
                const right = piece[piece.length - 1]!.x1;
                const y = piece[0]!.y;
                const even = widths.every((w) => Math.abs(w - mean) <= Math.max(4, mean * 0.8));
                const gaps = piece.slice(1).map((run, n) => run.x0 - piece[n]!.x1);
                const meanGap = gaps.reduce((s, v) => s + v, 0) / Math.max(1, gaps.length);
                // Dashes of a yield line stand apart. A stop line broken by glare does not.
                const open = meanGap >= mean * 0.45;
                if (
                    open &&
                    even &&
                    right - left >= width * 0.12 &&
                    right > width * 0.28 &&
                    left < width * 0.72 &&
                    !zebraChain(luma, width, piece)
                ) {
                    // Flat dashes stay dashed unless the mark clearly widens toward the camera.
                    const tall = piece.filter((run) => thickness(luma, width, run) >= 6).length >= piece.length * 0.6;
                    const teeth = tall && looksLikeTeeth(luma, width, piece) && piece.length >= 6;
                    found.push({
                        kind: "yield",
                        type: teeth ? "shark_teeth" : "dashed",
                        x0: left,
                        x1: right,
                        y0: y,
                        y1: y,
                        confidence: Math.min(0.95, 0.5 + count * 0.05),
                    });
                }
            }
            i = j > i ? j + 1 : i + 1;
        }
    }
    return joinYields(mergeYields(found), width);
}

/**
 * Stretches a found yield line along its row. A person or a worn dash can hide
 * the middle, so the first chain often covers only one side.
 */
function growYields(
    luma: Float32Array,
    lines: readonly CrossLine[],
    dashes: readonly Run[],
    width: number,
): CrossLine[] {
    const height = luma.length / width;
    return lines.map((line) => {
        const near = dashes.filter(
            (dash) =>
                Math.abs(dash.y - line.y0) <= 6 &&
                stripeLength(luma, width, height, dash) <= Math.max(12, (dash.x1 - dash.x0) * 0.9),
        );
        if (near.length === 0) return line;
        const reach = width * 0.24;
        let x0 = line.x0;
        let x1 = line.x1;
        let grew = true;
        while (grew) {
            grew = false;
            for (const dash of near) {
                if (dash.x1 < x0 && x0 - dash.x1 <= reach) {
                    x0 = dash.x0;
                    grew = true;
                }
                if (dash.x0 > x1 && dash.x0 - x1 <= reach) {
                    x1 = dash.x1;
                    grew = true;
                }
            }
        }
        if (x0 === line.x0 && x1 === line.x1) return line;
        const grown = { ...line, x0, x1 };
        // Growing into a zebra would drop the line. Keep the part that was found.
        return zebraBand(luma, width, grown) ? line : grown;
    });
}

/** Joins pieces of one yield line that a gap or a person split. */
function joinYields(lines: readonly CrossLine[], width: number): CrossLine[] {
    const sorted = [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const out: CrossLine[] = [];
    for (const line of sorted) {
        const prev = out.find(
            (other) =>
                Math.abs(other.y0 - line.y0) <= 8 && line.x0 - other.x1 < width * 0.32 && line.x0 >= other.x0 - 4,
        );
        if (!prev) {
            out.push({ ...line });
            continue;
        }
        prev.x0 = Math.min(prev.x0, line.x0);
        prev.x1 = Math.max(prev.x1, line.x1);
        prev.confidence = Math.max(prev.confidence, line.confidence);
        if (line.type === "shark_teeth") prev.type = "shark_teeth";
    }
    return out;
}

function looksLikeTeeth(luma: Float32Array, width: number, dashes: readonly Run[]): boolean {
    const height = luma.length / width;
    let votes = 0;
    for (const dash of dashes) {
        const x = Math.round((dash.x0 + dash.x1) / 2);
        const near = brightWidth(luma, width, height, x, Math.min(height - 1, dash.y + 3));
        const far = brightWidth(luma, width, height, x, Math.max(0, dash.y - 3));
        if (near >= far + 2) votes += 1;
    }
    return votes >= dashes.length * 0.6;
}

function brightWidth(luma: Float32Array, width: number, height: number, x: number, y: number): number {
    if (y < 0 || y >= height) return 0;
    let n = 0;
    for (let dx = -8; dx <= 8; dx += 1) {
        const xx = x + dx;
        if (xx >= 0 && xx < width && luma[y * width + xx]! >= MIN_LUMA) n += 1;
    }
    return n;
}

function mergeYields(lines: readonly CrossLine[]): CrossLine[] {
    const sorted = [...lines].sort((a, b) => a.y0 - b.y0);
    const out: CrossLine[] = [];
    for (const line of sorted) {
        const prev = out[out.length - 1];
        // Several rows of the same band, including a line that grew to the full width.
        if (prev && line.y0 - prev.y0 <= 10 && Math.min(line.x1, prev.x1) - Math.max(line.x0, prev.x0) > 20) {
            prev.x0 = Math.min(prev.x0, line.x0);
            prev.x1 = Math.max(prev.x1, line.x1);
            prev.confidence = Math.max(prev.confidence, line.confidence);
            if (line.type === "shark_teeth") prev.type = "shark_teeth";
        } else out.push({ ...line });
    }
    return out;
}

/**
 * A zebra repeats short bright bands along the road. A yield line is one band.
 * Distant stripes are only a few pixels tall, so their length alone is not enough.
 */
function zebraBand(luma: Float32Array, width: number, line: CrossLine): boolean {
    const height = luma.length / width;
    const reach = Math.max(16, Math.round(height * 0.08));
    const top = Math.max(1, line.y0 - reach);
    const bottom = Math.min(height - 2, line.y0 + reach);
    let bands = 0;
    let inside = false;
    for (let y = top; y <= bottom; y += 1) {
        const vals: number[] = [];
        for (let x = line.x0; x < line.x1; x += 5) vals.push(luma[y * width + x]!);
        const ranked = [...vals].sort((a, b) => a - b);
        const base = ranked[Math.floor(ranked.length / 2)] ?? 0;
        // A stripe row is brighter than the gaps. Sideways samples fail once a stripe is wider than the step.
        const hits = vals.filter((v) => v >= 120 && v >= base + 22).length;
        const on = vals.length > 0 && hits >= vals.length * 0.22;
        if (on && !inside) bands += 1;
        inside = on;
    }
    return bands >= 3;
}

/**
 * A zebra stripe is longer along the road than it is wide. A yield dash is the
 * other way round. The ridge often sits on the end of the stripe, where the
 * paint still looks thin, so the length is measured through the whole stripe.
 */
function zebraChain(luma: Float32Array, width: number, dashes: readonly Run[]): boolean {
    const height = luma.length / width;
    let long = 0;
    for (const dash of dashes) {
        const span = dash.x1 - dash.x0;
        if (stripeLength(luma, width, height, dash) > Math.max(12, span * 0.9)) long += 1;
    }
    return long >= dashes.length * 0.5;
}

function stripeLength(luma: Float32Array, width: number, height: number, run: Run): number {
    const x = Math.round((run.x0 + run.x1) / 2);
    const reach = Math.max(3, Math.round((run.x1 - run.x0) / 2) + 4);
    // Bright asphalt stays bright along the road. A stripe stays brighter than the pavement beside it.
    const onPaint = (y: number) => {
        const mid = luma[y * width + x]!;
        const left = luma[y * width + Math.max(0, x - reach)]!;
        const right = luma[y * width + Math.min(width - 1, x + reach)]!;
        return mid >= (left + right) / 2 + 14;
    };
    let n = 1;
    for (let y = run.y - 1; y >= 0 && onPaint(y) && n < 90; y -= 1) n += 1;
    for (let y = run.y + 1; y < height && onPaint(y) && n < 90; y += 1) n += 1;
    return n;
}

/** Zebra bars run along the road, so bright paint continues far above or below the bar. */
function looksLikeZebra(luma: Float32Array, width: number, line: Run): boolean {
    let bars = 0;
    for (let x = line.x0; x < line.x1; x += 8) {
        if (thickness(luma, width, { ...line, x0: x, x1: x + 1 }) > Math.max(14, width * 0.016)) bars += 1;
    }
    return bars >= 4;
}

function toLine(run: Run): CrossLine {
    const span = run.x1 - run.x0;
    return {
        kind: "stop",
        x0: run.x0,
        x1: run.x1,
        y0: run.y,
        y1: run.y,
        confidence: Math.round(Math.min(0.96, 0.45 + span / 800) * 100) / 100,
    };
}
