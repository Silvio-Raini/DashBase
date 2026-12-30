import { compactPlateText } from "./format.js";
import type { AutomaticPlateReading } from "./types.js";

export interface FramePlateHit {
    t: number;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    boxX: number;
    boxY: number;
    boxW: number;
    boxH: number;
}

const MAX_GAP_SEC = 1;
const TRACK_IOU = 0.2;

interface OpenTrack {
    compact: string;
    lastT: number;
    reading: AutomaticPlateReading;
}

/**
 * Follows each plate across frames. Two boxes in the same frame stay two
 * readings, even when they share a time span.
 */
export function mergePlateHits(hits: readonly FramePlateHit[]): AutomaticPlateReading[] {
    const byTime = new Map<number, FramePlateHit[]>();
    for (const hit of hits) {
        if (!compactPlateText(hit.number)) continue;
        const list = byTime.get(hit.t) ?? [];
        list.push(hit);
        byTime.set(hit.t, list);
    }
    const times = [...byTime.keys()].sort((a, b) => a - b);
    const open: OpenTrack[] = [];
    const done: AutomaticPlateReading[] = [];
    for (const t of times) {
        const frameHits = [...(byTime.get(t) ?? [])].sort((a, b) => b.confidence - a.confidence);
        const claimed = new Set<OpenTrack>();
        for (const hit of frameHits) {
            const compact = compactPlateText(hit.number);
            const track = bestTrack(open, claimed, hit, compact, t);
            if (!track) {
                open.push({ compact, lastT: t, reading: readingFromHit(hit) });
                continue;
            }
            claimed.add(track);
            track.compact = compact;
            track.lastT = t;
            track.reading.endSec = t;
            if (hit.confidence > track.reading.confidence) {
                track.reading.number = hit.number;
                track.reading.country = hit.country;
                track.reading.city = hit.city;
                track.reading.confidence = hit.confidence;
                track.reading.boxX = hit.boxX;
                track.reading.boxY = hit.boxY;
                track.reading.boxW = hit.boxW;
                track.reading.boxH = hit.boxH;
            }
        }
        for (let i = open.length - 1; i >= 0; i -= 1) {
            const track = open[i]!;
            if (t - track.lastT > MAX_GAP_SEC) {
                done.push(track.reading);
                open.splice(i, 1);
            }
        }
    }
    for (const track of open) done.push(track.reading);
    return done.sort((a, b) => a.startSec - b.startSec || a.boxX - b.boxX || a.number.localeCompare(b.number));
}

function bestTrack(
    open: readonly OpenTrack[],
    claimed: ReadonlySet<OpenTrack>,
    hit: FramePlateHit,
    compact: string,
    t: number,
): OpenTrack | null {
    let best: OpenTrack | null = null;
    let bestScore = 0;
    for (const track of open) {
        if (claimed.has(track)) continue;
        if (t - track.lastT > MAX_GAP_SEC) continue;
        if (track.lastT === t) continue;
        const overlap = boxIou(track.reading, hit);
        const sameNumber = track.compact === compact;
        if (overlap < TRACK_IOU && !sameNumber) continue;
        const score = overlap + (sameNumber ? 1 : 0);
        if (score > bestScore) {
            best = track;
            bestScore = score;
        }
    }
    return best;
}

function readingFromHit(hit: FramePlateHit): AutomaticPlateReading {
    return {
        number: hit.number,
        country: hit.country,
        city: hit.city,
        confidence: hit.confidence,
        startSec: hit.t,
        endSec: hit.t,
        boxX: hit.boxX,
        boxY: hit.boxY,
        boxW: hit.boxW,
        boxH: hit.boxH,
    };
}

/**
 * Matches each re-read plate to at most one unused correction. Box overlap
 * wins before a shared number, so two plates in the same span stay separate.
 */
export function assignCorrectionMatches<T extends CorrectionTarget>(
    kept: readonly T[],
    readings: readonly AutomaticPlateReading[],
): Array<T | null> {
    const assigned: Array<T | null> = readings.map(() => null);
    const claimed = new Set<string>();
    const boxPairs: { index: number; row: T; overlap: number }[] = [];
    for (let index = 0; index < readings.length; index += 1) {
        const reading = readings[index]!;
        for (const row of kept) {
            if (!timesOverlap(row, reading)) continue;
            const overlap = boxIou(row, reading);
            if (overlap >= 0.3) boxPairs.push({ index, row, overlap });
        }
    }
    boxPairs.sort((a, b) => b.overlap - a.overlap);
    for (const pair of boxPairs) {
        if (assigned[pair.index] || claimed.has(pair.row.id)) continue;
        assigned[pair.index] = pair.row;
        claimed.add(pair.row.id);
    }
    for (let index = 0; index < readings.length; index += 1) {
        if (assigned[index]) continue;
        const reading = readings[index]!;
        const compact = compactPlateText(reading.number);
        const unused = kept.filter(
            (row) => !claimed.has(row.id) && timesOverlap(row, reading) && compactPlateText(row.autoNumber) === compact,
        );
        if (unused.length === 0) continue;
        const match = unused.reduce((best, row) => (boxIou(row, reading) > boxIou(best, reading) ? row : best));
        assigned[index] = match;
        claimed.add(match.id);
    }
    return assigned;
}

interface CorrectionTarget {
    id: string;
    autoNumber: string;
    startSec: number;
    endSec: number;
    boxX: number;
    boxY: number;
    boxW: number;
    boxH: number;
}

function timesOverlap(a: { startSec: number; endSec: number }, b: { startSec: number; endSec: number }): boolean {
    return a.startSec <= b.endSec + 0.5 && b.startSec <= a.endSec + 0.5;
}

function boxIou(
    a: { boxX: number; boxY: number; boxW: number; boxH: number },
    b: { boxX: number; boxY: number; boxW: number; boxH: number },
): number {
    const left = Math.max(a.boxX, b.boxX);
    const top = Math.max(a.boxY, b.boxY);
    const right = Math.min(a.boxX + a.boxW, b.boxX + b.boxW);
    const bottom = Math.min(a.boxY + a.boxH, b.boxY + b.boxH);
    const inter = Math.max(0, right - left) * Math.max(0, bottom - top);
    const union = a.boxW * a.boxH + b.boxW * b.boxH - inter;
    return union > 0 ? inter / union : 0;
}
