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
    /** Largest change of size between two samples, as a factor. */
    maxGrowth: number;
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
                const cost = this.cost(guess, box, index - lastOf(track).index);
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

    private cost(a: Rect, b: Rect, steps: number): number | null {
        const size = Math.max(a.w, a.h, b.w, b.h);
        const shift = Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2);
        const growth = Math.abs(Math.log(Math.sqrt((b.w * b.h) / (a.w * a.h))));
        const reach = Math.max(this.rules.minReach, this.rules.maxShift * size) * (steps > 1 ? 1.3 : 1);
        if (shift > reach || growth > Math.log(this.rules.maxGrowth)) return null;
        return shift / reach + growth - iouOf(a, b) + (steps - 1) * 0.5;
    }
}

function lastOf<T extends Rect & { score: number }>(track: Track<T>): Sighting<T> {
    return track.sightings[track.sightings.length - 1]!;
}

/** Continues the last movement at half speed. */
function predicted<T extends Rect & { score: number }>(track: Track<T>, index: number): Rect {
    const last = lastOf(track);
    const before = track.sightings[track.sightings.length - 2];
    if (!before) return last.box;
    const k = (0.5 * (index - last.index)) / (last.index - before.index);
    const a = before.box;
    const b = last.box;
    return {
        x: b.x + (b.x + b.w / 2 - a.x - a.w / 2) * k,
        y: b.y + (b.y + b.h / 2 - a.y - a.h / 2) * k,
        w: b.w,
        h: b.h,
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
                const mix = (key: "x" | "y" | "w" | "h" | "score") => prev.box[key] + (next.box[key] - prev.box[key]) * share;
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
