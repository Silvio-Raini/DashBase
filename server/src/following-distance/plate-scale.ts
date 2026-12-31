// Second opinion on a vehicle's real width from the license plate it carries.

import { isoCountry } from "../plates/details.js";
import { compactPlateText } from "../plates/format.js";
import { canBridge, mixBox } from "../plates/history.js";
import type { Rect } from "../plates/image.js";
import type { PlateBoxSample, PlateReadingRow } from "../plates/types.js";
import { PLATE_MIN_CHARACTERS, PLATE_WIDTH_M } from "./calibration.js";

/** Matches SURE_TRACK_CONFIDENCE in ../plates/recognize.ts. */
const MIN_PLATE_CONFIDENCE = 0.75;
/** Narrower plates, in pixels of the original, are measured too coarsely. */
const MIN_PLATE_PX = 60;
/** The detector draws single-line plates about 2.5 to 3 times as wide as high; squarer boxes are two-line plates. */
const MIN_PLATE_ASPECT = 2.2;
/** Plates sit in the lower part of a vehicle. */
const MIN_PLATE_ROW = 0.3;
const MIN_MATCHES = 4;
/** Largest mean deviation of single width ratios from their median. */
const MAX_RATIO_SPREAD = 0.08;

/** Path of one plate of known width, in pixels of the vehicle view. */
export interface PlatePath {
    /** Shared by every path of one vehicle. */
    vehicle: string;
    widthM: number;
    /** Narrowest usable plate in view pixels. */
    minPx: number;
    samples: readonly PlateBoxSample[];
}

/** Keeps the sure readings whose plate has a known standard width. `scale` maps original pixels to the view. */
export function platePaths(
    readings: readonly PlateReadingRow[],
    scale: number,
    minCharactersOf: Readonly<Record<string, number>> = PLATE_MIN_CHARACTERS,
): PlatePath[] {
    const paths: PlatePath[] = [];
    for (const reading of readings) {
        const country = isoCountry(reading.countryCode ?? reading.country);
        const minCharacters = country ? minCharactersOf[country] : undefined;
        if (minCharacters === undefined || !(reading.confidence >= MIN_PLATE_CONFIDENCE)) continue;
        if (compactPlateText(reading.number).length < minCharacters) continue;
        // Readings added by hand have no path.
        const history = reading.boxHistory ?? [];
        if (history.length < 2 || !history.every((sample) => sample.w > 0 && sample.h > 0)) continue;
        if (medianOf(history.map((sample) => sample.w / sample.h)) < MIN_PLATE_ASPECT) continue;
        if (Math.max(...history.map((sample) => sample.w)) < MIN_PLATE_PX) continue;
        paths.push({
            vehicle: reading.trackId ?? reading.id,
            widthM: PLATE_WIDTH_M,
            minPx: MIN_PLATE_PX * scale,
            samples: history.map(({ t, x, y, w, h }) => ({
                t,
                x: x * scale,
                y: y * scale,
                w: w * scale,
                h: h * scale,
            })),
        });
    }
    return paths;
}

/** Collects how wide a vehicle looks compared with its plate. */
export class PlateScale {
    private readonly widths = new Map<string, number[]>();

    /** `others` are the remaining vehicles of the same frame. */
    add(paths: readonly PlatePath[], t: number, box: Rect, others: readonly Rect[]): void {
        for (const path of paths) {
            const plate = plateAt(path.samples, t);
            if (!plate || plate.w < path.minPx || !carries(box, plate)) continue;
            // A plate in overlapping boxes belongs to the nearer vehicle.
            if (others.some((other) => other !== box && other.y + other.h > box.y + box.h && carries(other, plate))) {
                continue;
            }
            const list = this.widths.get(path.vehicle) ?? [];
            list.push((path.widthM * box.w) / plate.w);
            this.widths.set(path.vehicle, list);
        }
    }

    /** Real width of the vehicle in meters, or null without enough agreeing matches. */
    widthM(): number | null {
        let best: number[] = [];
        for (const list of this.widths.values()) if (list.length > best.length) best = list;
        if (best.length < MIN_MATCHES) return null;
        const width = medianOf(best);
        const spread = best.reduce((sum, value) => sum + Math.abs(value - width) / width, 0) / best.length;
        return spread <= MAX_RATIO_SPREAD ? width : null;
    }
}

function carries(box: Rect, plate: Rect): boolean {
    const cx = plate.x + plate.w / 2;
    const cy = plate.y + plate.h / 2;
    return (
        cx > box.x && cx < box.x + box.w && cy > box.y + box.h * MIN_PLATE_ROW && cy < box.y + box.h && plate.w < box.w
    );
}

function plateAt(samples: readonly PlateBoxSample[], t: number): Rect | null {
    const first = samples[0];
    const last = samples[samples.length - 1];
    if (!first || !last || t < first.t || t > last.t) return null;
    let low = 0;
    let high = samples.length - 1;
    while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (samples[middle]!.t <= t) low = middle;
        else high = middle;
    }
    const a = samples[low]!;
    const b = samples[high]!;
    if (t === a.t) return a;
    if (t === b.t) return b;
    return canBridge(a, b) ? mixBox(a, b, (t - a.t) / (b.t - a.t)) : null;
}

export function medianOf(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
