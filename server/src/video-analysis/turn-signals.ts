// Watches the vehicles of an analysis in a denser pass over their crops and
// finds those whose turn signals blink.

import { type BlinkEpisode, findBlinks, GRID_H, GRID_W, lampness, MIN_WATCH_SEC } from "./blink.js";
import type { DecodePart } from "./decode.js";
import { type Rect, type RgbImage, resample } from "./image.js";
import { isInside, type RoadLayout, type VehicleSample } from "./road-layout.js";

/** Five samples per flash of the fastest signal. */
export const SIGNAL_FPS = 10;
/** Narrower vehicles, in shares of the frame width, show no readable lamp. */
const MIN_WIDTH = 0.045;
/** Vehicles watched at the same time; the largest go first. */
const MAX_WATCHED = 5;
/** Flatter boxes show a vehicle from the side. */
const MIN_END_VIEW = 0.5;
/** Longer stretches are judged in overlapping pieces, which bounds memory. */
const PIECE_SEC = 30;
const PIECE_OVERLAP_SEC = 3;
/** Cells around the grid that the alignment may shift into. */
const MARGIN = 3;
/** Seconds on either side over which the reference for alignment is averaged. */
const ALIGN_SEC = 1.5;
/** Cost of shifting by one cell, in gray levels. */
const SHIFT_COST = 0.5;
/** Longer pauses between watched vehicles are skipped instead of decoded. */
const SKIP_SEC = 8;
/** Each cell keeps the most lamp-like of FINE by FINE pixels, so thin LED strips survive. */
const FINE = 3;
const OUTER_W = GRID_W + 2 * MARGIN;
const OUTER_H = GRID_H + 2 * MARGIN;

export interface VehicleBlink extends BlinkEpisode {
    vehicleId: string;
}

/** Frames `1 / SIGNAL_FPS` apart from `part.startSec`, scaled to `width` by `height` before the crop. */
export type DenseSource = (part: DecodePart, width: number, height: number, count: number) => AsyncIterable<RgbImage>;

interface Watch {
    vehicleId: string;
    samples: VehicleSample[];
}

export async function findTurnSignals(
    layout: RoadLayout,
    size: { width: number; height: number },
    source: DenseSource,
): Promise<VehicleBlink[]> {
    const first = (w: Watch) => w.samples[0]!.t;
    const last = (w: Watch) => w.samples[w.samples.length - 1]!.t;
    const spans: Watch[][] = [];
    let end = Number.NEGATIVE_INFINITY;
    for (const w of watchesOf(layout).sort((a, b) => first(a) - first(b))) {
        if (first(w) - end > SKIP_SEC) spans.push([]);
        spans[spans.length - 1]!.push(w);
        end = Math.max(end, last(w));
    }
    const out: VehicleBlink[] = [];
    for (const span of spans) out.push(...(await watchSpan(span, layout, size, source)));
    return joined(out);
}

async function watchSpan(
    queue: readonly Watch[],
    layout: RoadLayout,
    size: { width: number; height: number },
    source: DenseSource,
): Promise<VehicleBlink[]> {
    const sx = size.width / layout.width;
    const sy = size.height / layout.height;
    const first = (w: Watch) => w.samples[0]!.t;
    const last = (w: Watch) => w.samples[w.samples.length - 1]!.t;
    const startSec = Math.floor(first(queue[0]!) * SIGNAL_FPS) / SIGNAL_FPS;
    const endSec = Math.max(...queue.map(last));

    // Only the band of rows in which the watched vehicles appear is decoded.
    let top = size.height;
    let bottom = 0;
    for (const w of queue) {
        for (const { box } of w.samples) {
            top = Math.min(top, (box[1] - box[3] * 0.25) * sy);
            bottom = Math.max(bottom, (box[1] + box[3] * 1.25) * sy);
        }
    }
    top = Math.max(0, Math.floor(top / 2) * 2);
    bottom = Math.min(size.height, Math.ceil(bottom / 2) * 2);
    const part = { startSec, rows: { top, height: bottom - top } };

    const out: VehicleBlink[] = [];
    const open = new Map<Watch, { t0: number; cuts: Cut[] }>();
    const close = (w: Watch) => {
        const seen = open.get(w)!;
        open.delete(w);
        for (const blink of findBlinks(alignedCrops(seen.cuts), seen.t0, SIGNAL_FPS)) {
            out.push({ ...blink, vehicleId: w.vehicleId });
        }
    };
    let next = 0;
    let i = 0;
    const count = Math.ceil((endSec - startSec) * SIGNAL_FPS) + 1;
    for await (const image of source(part, size.width, size.height, count)) {
        const t = startSec + i / SIGNAL_FPS;
        i += 1;
        while (next < queue.length && first(queue[next]!) <= t + 1e-6) {
            open.set(queue[next]!, { t0: t, cuts: [] });
            next += 1;
        }
        for (const [w, seen] of open) {
            if (t > last(w) + 1e-6) {
                close(w);
                continue;
            }
            const [x, y, bw, bh] = boxAt(w.samples, t);
            seen.cuts.push(cutOf(image, { x: x * sx, y: y * sy - top, w: bw * sx, h: bh * sy }));
        }
    }
    for (const w of [...open.keys()]) close(w);
    return out;
}

/** Unbroken stretches in which a vehicle is large and fully visible. */
function watchesOf(layout: RoadLayout): Watch[] {
    const candidates = layout.vehicles.filter((v) => v.type !== "motorcycle");
    const chosen = new Map<number, Set<string>>();
    const byIndex = new Map<number, { id: string; w: number }[]>();
    for (const v of candidates) {
        for (const s of v.samples) {
            if (s.w < MIN_WIDTH || !isInside(s) || s.h / s.w < MIN_END_VIEW) continue;
            const list = byIndex.get(s.index) ?? [];
            list.push({ id: v.id, w: s.w });
            byIndex.set(s.index, list);
        }
    }
    for (const [index, list] of byIndex) {
        chosen.set(
            index,
            new Set(
                list
                    .sort((a, b) => b.w - a.w)
                    .slice(0, MAX_WATCHED)
                    .map((e) => e.id),
            ),
        );
    }
    const watches: Watch[] = [];
    const keep = (vehicleId: string, samples: VehicleSample[]) => {
        if (samples.length < 2 || samples[samples.length - 1]!.t - samples[0]!.t < MIN_WATCH_SEC) return;
        let from = 0;
        while (from < samples.length - 1) {
            let to = from;
            while (to + 1 < samples.length && samples[to + 1]!.t - samples[from]!.t <= PIECE_SEC) to += 1;
            watches.push({ vehicleId, samples: samples.slice(from, to + 1) });
            if (to === samples.length - 1) break;
            let back = to;
            while (back > from + 1 && samples[to]!.t - samples[back]!.t < PIECE_OVERLAP_SEC) back -= 1;
            from = back;
        }
    };
    for (const v of candidates) {
        let run: VehicleSample[] = [];
        for (const s of v.samples) {
            const prev = run[run.length - 1];
            const isWatched = chosen.get(s.index)?.has(v.id) ?? false;
            if (prev && (!isWatched || s.index !== prev.index + 1 || isJump(prev, s))) {
                keep(v.id, run);
                run = [];
            }
            if (isWatched) run.push(s);
        }
        keep(v.id, run);
    }
    return watches;
}

/** A sudden change of size means the track switched vehicles or the picture was cut. */
function isJump(a: VehicleSample, b: VehicleSample): boolean {
    return Math.abs(Math.log(b.w / a.w)) > 0.3 || Math.abs(Math.log(b.h / a.h)) > 0.3;
}

function boxAt(samples: readonly VehicleSample[], t: number): [number, number, number, number] {
    let i = 1;
    while (i < samples.length - 1 && samples[i]!.t < t) i += 1;
    const a = samples[i - 1]!;
    const b = samples[i]!;
    const k = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
    const at = (j: 0 | 1 | 2 | 3) => a.box[j] + (b.box[j] - a.box[j]) * k;
    return [at(0), at(1), at(2), at(3)];
}

/** The grid of a vehicle with its margin. */
interface Cut {
    rgb: Uint8Array;
    /** Brightness less its mean over the inner part. */
    gray: Float32Array;
}

const INNER_X = [4, GRID_W - 4] as const;
const INNER_Y = [3, GRID_H - 3] as const;

function cutOf(image: RgbImage, box: Rect): Cut {
    const cw = box.w / GRID_W;
    const ch = box.h / GRID_H;
    const fw = OUTER_W * FINE;
    const fine = resample(
        image,
        { x: box.x - MARGIN * cw, y: box.y - MARGIN * ch, w: OUTER_W * cw, h: OUTER_H * ch },
        fw,
        OUTER_H * FINE,
    );
    const rgb = new Uint8Array(OUTER_W * OUTER_H * 3);
    const gray = new Float32Array(OUTER_W * OUTER_H);
    for (let i = 0; i < gray.length; i += 1) {
        const origin = Math.floor(i / OUTER_W) * FINE * fw + (i % OUTER_W) * FINE;
        let peak = Number.NEGATIVE_INFINITY;
        let at = origin * 3;
        let sum = 0;
        for (let y = 0; y < FINE; y += 1) {
            for (let x = 0; x < FINE; x += 1) {
                const o = (origin + y * fw + x) * 3;
                const r = fine[o]!;
                const g = fine[o + 1]!;
                const b = fine[o + 2]!;
                sum += (r + 2 * g + b) / 4;
                const v = lampness(r, g, b);
                if (v > peak) {
                    peak = v;
                    at = o;
                }
            }
        }
        gray[i] = sum / (FINE * FINE);
        rgb[i * 3] = fine[at]!;
        rgb[i * 3 + 1] = fine[at + 1]!;
        rgb[i * 3 + 2] = fine[at + 2]!;
    }
    let mean = 0;
    for (let y = INNER_Y[0]; y < INNER_Y[1]; y += 1) {
        for (let x = INNER_X[0]; x < INNER_X[1]; x += 1) mean += gray[(y + MARGIN) * OUTER_W + x + MARGIN]!;
    }
    mean /= (INNER_X[1] - INNER_X[0]) * (INNER_Y[1] - INNER_Y[0]);
    for (let i = 0; i < gray.length; i += 1) gray[i]! -= mean;
    return { rgb, gray };
}

/**
 * Shifts each cut onto the average of its neighbors, since boxes interpolated
 * between sparse samples wander by more than a lamp is wide. Starting from
 * the unshifted average keeps the shift from drifting away from the box.
 */
function alignedCrops(cuts: readonly Cut[]): Uint8Array[] {
    const rough = shiftsOf(
        cuts,
        cuts.map(() => [0, 0]),
    );
    const shifts = shiftsOf(cuts, rough);
    return cuts.map(({ rgb }, i) => {
        const [dx, dy] = shifts[i]!;
        const crop = new Uint8Array(GRID_W * GRID_H * 3);
        for (let y = 0; y < GRID_H; y += 1) {
            const row = (y + MARGIN + dy) * OUTER_W + MARGIN + dx;
            crop.set(rgb.subarray(row * 3, (row + GRID_W) * 3), y * GRID_W * 3);
        }
        return crop;
    });
}

type Shift = [number, number];

function shiftsOf(cuts: readonly Cut[], prior: readonly Shift[]): Shift[] {
    const cells = GRID_W * GRID_H;
    const reach = Math.round(ALIGN_SEC * SIGNAL_FPS);
    const sum = new Float64Array(cells);
    const add = (i: number, sign: number) => {
        const { gray } = cuts[i]!;
        const [dx, dy] = prior[i]!;
        for (let y = INNER_Y[0]; y < INNER_Y[1]; y += 1) {
            const row = (y + MARGIN + dy) * OUTER_W + MARGIN + dx;
            for (let x = INNER_X[0]; x < INNER_X[1]; x += 1) sum[y * GRID_W + x]! += sign * gray[row + x]!;
        }
    };
    const inner = (INNER_X[1] - INNER_X[0]) * (INNER_Y[1] - INNER_Y[0]);
    const ref = new Float32Array(cells);
    let lo = 0;
    let hi = 0;
    return cuts.map(({ gray }, i): Shift => {
        while (hi < Math.min(cuts.length, i + reach + 1)) add(hi++, 1);
        while (lo < i - reach) add(lo++, -1);
        for (let c = 0; c < cells; c += 1) ref[c] = sum[c]! / (hi - lo);
        let best = Number.POSITIVE_INFINITY;
        let shift: Shift = [0, 0];
        for (let dy = -MARGIN; dy <= MARGIN; dy += 1) {
            for (let dx = -MARGIN; dx <= MARGIN; dx += 1) {
                let cost = SHIFT_COST * (Math.abs(dx) + Math.abs(dy)) * inner;
                for (let y = INNER_Y[0]; y < INNER_Y[1] && cost < best; y += 1) {
                    const row = (y + MARGIN + dy) * OUTER_W + MARGIN + dx;
                    for (let x = INNER_X[0]; x < INNER_X[1]; x += 1) {
                        cost += Math.abs(gray[row + x]! - ref[y * GRID_W + x]!);
                    }
                }
                if (cost < best) {
                    best = cost;
                    shift = [dx, dy];
                }
            }
        }
        return shift;
    });
}

/** Joins episodes that overlapping pieces of one vehicle both found. */
function joined(blinks: VehicleBlink[]): VehicleBlink[] {
    const out: VehicleBlink[] = [];
    for (const b of [...blinks].sort((p, q) => p.start - q.start)) {
        const prev = out.find(
            (o) => o.vehicleId === b.vehicleId && o.direction === b.direction && b.start <= o.end + 1,
        );
        if (!prev) {
            // Pieces that disagree about one stretch keep the surer reading.
            const rival = out.findIndex((o) => o.vehicleId === b.vehicleId && b.start < o.end);
            if (rival < 0) out.push({ ...b });
            else if (b.confidence > out[rival]!.confidence) out[rival] = { ...b };
            continue;
        }
        if (b.confidence > prev.confidence) prev.lamps = b.lamps;
        prev.end = Math.max(prev.end, b.end);
        prev.confidence = Math.max(prev.confidence, b.confidence);
    }
    return out;
}
