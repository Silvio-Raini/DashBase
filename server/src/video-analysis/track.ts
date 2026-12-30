import { medianOf } from "../following-distance/plate-scale.js";
import { iouOf } from "../plates/geometry.js";
import type { Rect } from "./image.js";

export interface Sighting<T extends Rect & { score: number }> {
    /** Index of the sampled frame. */
    index: number;
    box: T;
}

export interface Track<T extends Rect & { score: number }> {
    sightings: Sighting<T>[];
    /** Small copies of the object kept for a later look. */
    crops: { index: number; quality: number; pixels: Uint8Array }[];
}

export interface TrackRules {
    /** Largest shift between two samples, in sizes of the larger box. */
    maxShift: number;
    /** Shift always allowed, in pixels. Small, distant objects move far for their size. */
    minReach: number;
    /** Largest growth between two samples, as a factor. */
    maxGrowth: number;
    /** Largest shrink between two samples, as a factor. */
    maxShrink: number;
    /** Largest change of size across missed samples, as a factor. */
    maxDrift: number;
    /** Largest shift in pixels, however large the box. */
    maxReach?: number;
    /** Largest change of the aspect ratio, as a factor. */
    maxReshape?: number;
    /** Samples a track survives without a sighting. */
    maxMissed: number;
}

/** Links the boxes of consecutive samples into tracks, best matches first. */
export class Tracker<T extends Rect & { score: number }> {
    readonly tracks: Track<T>[] = [];
    private open: Track<T>[] = [];

    constructor(private readonly rules: TrackRules) {}

    /** Returns the track each box joined, in the order of `boxes`. */
    add(index: number, boxes: readonly T[]): Track<T>[] {
        this.open = this.open.filter((track) => index - lastOf(track).index <= this.rules.maxMissed + 1);
        const pairs: { track: Track<T>; i: number; cost: number }[] = [];
        for (const track of this.open) {
            const guess = predicted(track, index);
            boxes.forEach((box, i) => {
                const cost = this.cost(track, guess, box, index - lastOf(track).index);
                if (cost !== null) pairs.push({ track, i, cost });
            });
        }
        pairs.sort((a, b) => a.cost - b.cost);
        const joined: (Track<T> | undefined)[] = new Array(boxes.length);
        const taken = new Set<Track<T>>();
        for (const { track, i } of pairs) {
            if (joined[i] || taken.has(track)) continue;
            taken.add(track);
            track.sightings.push({ index, box: boxes[i]! });
            joined[i] = track;
        }
        return boxes.map((box, i) => {
            const known = joined[i];
            if (known) return known;
            const track: Track<T> = { sightings: [{ index, box }], crops: [] };
            this.tracks.push(track);
            this.open.push(track);
            return track;
        });
    }

    private cost(track: Track<T>, guess: Rect, b: Rect, steps: number): number | null {
        const { maxShift, minReach, maxGrowth, maxShrink, maxDrift } = this.rules;
        const { maxReach = Number.POSITIVE_INFINITY, maxReshape = Number.POSITIVE_INFINITY } = this.rules;
        const last = lastOf(track).box;
        const size = Math.max(guess.w, guess.h, b.w, b.h);
        const shift = Math.hypot(guess.x + guess.w / 2 - b.x - b.w / 2, guess.y + guess.h / 2 - b.y - b.h / 2);
        const reach = Math.min(maxReach, Math.max(minReach, maxShift * size)) * (steps > 1 ? 1.3 : 1);
        if (shift > reach) return null;
        if (Math.abs(Math.log((b.w * last.h) / (b.h * last.w))) > Math.log(maxReshape)) return null;
        const change = growthOf(last, b);
        const up = Math.log(steps > 1 ? Math.min(maxDrift, maxGrowth) : maxGrowth);
        const down = Math.log(steps > 1 ? Math.min(maxDrift, maxShrink) : maxShrink);
        if (change > up || -change > down) return null;
        let cost = shift / reach + Math.abs(growthOf(guess, b)) - iouOf(guess, b) + (steps - 1) * 0.5;
        const before = track.sightings[track.sightings.length - 2]?.box;
        if (before) {
            const dx = last.x + last.w / 2 - before.x - before.w / 2;
            const dy = last.y + last.h / 2 - before.y - before.h / 2;
            const ex = b.x + b.w / 2 - last.x - last.w / 2;
            const ey = b.y + b.h / 2 - last.y - last.h / 2;
            const was = Math.hypot(dx, dy);
            const now = Math.hypot(ex, ey);
            // A steady object does not turn back sharply.
            if (was > size * 0.4 && now > size * 0.4 && (dx * ex + dy * ey) / (was * now) < -0.3) return null;
            const trend = growthOf(before, last);
            if (Math.abs(trend) > 0.2 && Math.abs(change) > 0.2 && trend * change < 0) cost += 0.5;
            // Nor does it suddenly grow much faster than before.
            if (Math.abs(change) > 0.5 && Math.abs(change - trend) > 0.5) return null;
        }
        return cost;
    }
}

function lastOf<T extends Rect & { score: number }>(track: Track<T>): Sighting<T> {
    return track.sightings[track.sightings.length - 1]!;
}

function growthOf(a: Rect, b: Rect): number {
    return Math.log(Math.sqrt((b.w * b.h) / (a.w * a.h)));
}

/** Continues the last movement at half speed. */
function predicted<T extends Rect & { score: number }>(track: Track<T>, index: number): Rect {
    const last = lastOf(track);
    const before = track.sightings[track.sightings.length - 2];
    if (!before) return last.box;
    const k = (0.5 * (index - last.index)) / (last.index - before.index);
    const a = before.box;
    const b = last.box;
    const scale = Math.exp(Math.max(-0.5, Math.min(0.5, growthOf(a, b) * k)));
    const w = b.w * scale;
    const h = b.h * scale;
    return {
        x: b.x + (b.x + b.w / 2 - a.x - a.w / 2) * k - (w - b.w) / 2,
        y: b.y + (b.y + b.h / 2 - a.y - a.h / 2) * k - (h - b.h) / 2,
        w,
        h,
    };
}

export function medianScore(track: Track<Rect & { score: number }>): number {
    return medianOf(track.sightings.map(({ box }) => box.score));
}

/** Keeps the `limit` best crops of a track. */
export function offerCrop(
    track: Track<Rect & { score: number }>,
    index: number,
    quality: number,
    limit: number,
    cut: () => Uint8Array,
): void {
    if (track.crops.length >= limit) {
        const worst = track.crops.reduce((a, b) => (b.quality < a.quality ? b : a));
        if (quality <= worst.quality * 1.15) return;
        track.crops.splice(track.crops.indexOf(worst), 1);
    }
    track.crops.push({ index, quality, pixels: cut() });
}

/** The sightings with short gaps filled in. */
export function filledSightings<T extends Rect & { score: number }>(track: Track<T>): Sighting<T>[] {
    const out: Sighting<T>[] = [];
    track.sightings.forEach((next, i) => {
        const prev = track.sightings[i - 1];
        if (prev) {
            for (let index = prev.index + 1; index < next.index; index += 1) {
                const share = (index - prev.index) / (next.index - prev.index);
                const mix = (key: "x" | "y" | "w" | "h" | "score") =>
                    prev.box[key] + (next.box[key] - prev.box[key]) * share;
                out.push({
                    index,
                    box: { ...prev.box, x: mix("x"), y: mix("y"), w: mix("w"), h: mix("h"), score: mix("score") },
                });
            }
        }
        out.push(next);
    });
    return out;
}
