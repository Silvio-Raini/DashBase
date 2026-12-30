// Keeps plates the owner deleted out of later automatic reads. A re-read may
// read the same object differently, so its time span and path decide.

import { compactPlateText } from "./format.js";
import { iouOf } from "./geometry.js";
import { growthOf, mixBox, shiftOf } from "./history.js";
import type { Rect } from "./image.js";
import {
    type AutomaticPlateReading,
    OWNER_PLATE_CONFIDENCE,
    type PlateBoxSample,
    type PlateReadingRow,
    type PlateSuppression,
} from "./types.js";
import { plateDistance } from "./vote.js";

interface Tolerance {
    minIou: number;
    /** Share of the smaller box inside the other, for a box around part of the object. */
    minCover: number;
    /** Distance between centers in widths of the larger box. */
    maxShift: number;
    maxGrowth: number;
}

const SAME_PLACE: Tolerance = { minIou: 0.25, minCover: 0.6, maxShift: 0.4, maxGrowth: 2.5 };
const NEAR_PLACE: Tolerance = { minIou: 0.1, minCover: 0.4, maxShift: 1, maxGrowth: 3.5 };
/** Share of the compared moments at which two paths must agree. */
const MIN_AGREEMENT = 0.5;
const COMPARE_STEPS = 24;
/** Longest gap between two sightings of one object that only the place links. */
const MAX_GAP_SEC = 1;
/** A similar text links sightings as far apart as the reader joins them. */
const MAX_SIMILAR_GAP_SEC = 5;
/** Paths that pause longer than this have no known place in between. */
const MAX_PAUSE_SEC = 2.5;
const EDGE_SLACK_SEC = 0.3;

type Placed = Pick<AutomaticPlateReading, "startSec" | "endSec" | "boxX" | "boxY" | "boxW" | "boxH" | "boxHistory">;

export function suppressionOf(row: PlateReadingRow, at: string): PlateSuppression {
    const boxHistory = row.boxHistory ?? [];
    const isAddedByHand =
        row.corrected &&
        row.autoConfidence === OWNER_PLATE_CONFIDENCE &&
        !row.trackId &&
        !row.rawPlate &&
        boxHistory.length === 0;
    return {
        id: crypto.randomUUID(),
        userId: row.userId,
        assetId: row.assetId,
        texts: textsOf(row.autoNumber, row.rawPlate, row.number),
        startSec: row.startSec,
        endSec: row.endSec,
        boxX: row.boxX,
        boxY: row.boxY,
        boxW: row.boxW,
        boxH: row.boxH,
        boxHistory,
        hasLocation: !isAddedByHand && row.boxW > 0 && row.boxH > 0,
        createdAt: at,
    };
}

/** The readings of a re-read that show a deleted plate. */
export function suppressedReadings(
    readings: readonly AutomaticPlateReading[],
    suppressions: readonly PlateSuppression[],
): Set<AutomaticPlateReading> {
    const dropped = new Set<AutomaticPlateReading>();
    if (suppressions.length === 0) return dropped;
    const droppedTracks = new Set<string>();
    for (const reading of readings) {
        if (!suppressions.some((suppression) => isSuppressedBy(suppression, reading))) continue;
        dropped.add(reading);
        if (reading.trackId) droppedTracks.add(reading.trackId);
    }
    // The reader joins sightings of one vehicle under one track id.
    for (const reading of readings) {
        if (reading.trackId && droppedTracks.has(reading.trackId)) dropped.add(reading);
    }
    return dropped;
}

/** A correction of the same plate, or one whose own path the reading follows. */
export function claimsSuppressed(row: PlateReadingRow, reading: AutomaticPlateReading): boolean {
    const texts = textsOf(reading.number, reading.rawPlate);
    if (textsOf(row.number, row.autoNumber).some((text) => texts.includes(text))) return true;
    return Boolean(row.boxHistory?.length) && (agreement(row, reading, SAME_PLACE) ?? 0) >= MIN_AGREEMENT;
}

export function isSuppressedBy(suppression: PlateSuppression, reading: AutomaticPlateReading): boolean {
    const texts = textsOf(reading.number, reading.rawPlate);
    if (texts.some((text) => suppression.texts.includes(text))) return true;
    if (!suppression.hasLocation || !(reading.boxW > 0 && reading.boxH > 0)) return false;
    const isSimilar = texts.some((text) => suppression.texts.some((other) => areSimilar(text, other)));
    return samePlace(suppression, reading, isSimilar);
}

function samePlace(a: Placed, b: Placed, isSimilar: boolean): boolean {
    const tolerance = isSimilar ? NEAR_PLACE : SAME_PLACE;
    const gap = Math.max(a.startSec, b.startSec) - Math.min(a.endSec, b.endSec);
    if (gap > (isSimilar ? MAX_SIMILAR_GAP_SEC : MAX_GAP_SEC)) return false;
    const pathA = pathOf(a);
    const pathB = pathOf(b);
    if (pathA.length === 0 || pathB.length === 0) {
        // A single box may come from any moment of its span.
        return boxesDuring(a, b).some((one) => boxesDuring(b, a).some((other) => coincide(one, other, tolerance)));
    }
    if (gap <= 0) {
        const share = agreement(a, b, tolerance);
        if (share !== null) return share >= MIN_AGREEMENT;
        // One path pauses while the other is seen: compare across that pause.
        const [outer, inner] = pathA[0]!.t <= pathB[0]!.t ? [pathA, pathB] : [pathB, pathA];
        const start = inner[0]!;
        const before = [...outer].reverse().find((sample) => sample.t <= start.t) ?? outer[0]!;
        const after = outer.find((sample) => sample.t >= start.t) ?? outer[outer.length - 1]!;
        return coincide(before, start, tolerance) || coincide(after, inner[inner.length - 1]!, tolerance);
    }
    const [first, second] = a.startSec <= b.startSec ? [pathA, pathB] : [pathB, pathA];
    const end = first[first.length - 1]!;
    const start = second[0]!;
    if (coincide(end, start, tolerance)) return true;
    return gap <= MAX_GAP_SEC && coincide(end, start, NEAR_PLACE) && (isSimilar || movesToward(first, start));
}

/** Share of the shared moments at which both paths agree; null without such moments. */
function agreement(a: Placed, b: Placed, tolerance: Tolerance): number | null {
    const pathA = pathOf(a);
    const pathB = pathOf(b);
    if (pathA.length === 0 || pathB.length === 0) return null;
    const from = Math.max(pathA[0]!.t, pathB[0]!.t);
    const to = Math.min(pathA[pathA.length - 1]!.t, pathB[pathB.length - 1]!.t);
    if (to < from) return null;
    const steps = to > from ? COMPARE_STEPS : 0;
    let compared = 0;
    let agreed = 0;
    for (let i = 0; i <= steps; i += 1) {
        const t = steps > 0 ? from + ((to - from) * i) / steps : from;
        const one = boxAt(pathA, t);
        const other = boxAt(pathB, t);
        if (!one || !other) continue;
        compared += 1;
        if (coincide(one, other, tolerance)) agreed += 1;
    }
    return compared > 0 ? agreed / compared : null;
}

function coincide(a: Rect, b: Rect, tolerance: Tolerance): boolean {
    if (!(a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0)) return false;
    if (iouOf(a, b) >= tolerance.minIou) return true;
    if (growthOf(a, b) > tolerance.maxGrowth) return false;
    const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    const cover = (Math.max(0, width) * Math.max(0, height)) / Math.min(a.w * a.h, b.w * b.h);
    return cover >= tolerance.minCover || shiftOf(a, b) <= tolerance.maxShift;
}

/** True when the path, carried on to `next.t`, arrives near `next`. */
function movesToward(path: readonly PlateBoxSample[], next: PlateBoxSample): boolean {
    const end = path[path.length - 1]!;
    const before = [...path].reverse().find((sample) => end.t - sample.t >= 0.2);
    if (!before || next.t <= end.t) return false;
    const ahead = mixBox(before, end, (next.t - before.t) / (end.t - before.t));
    return ahead.w > 0 && ahead.h > 0 && coincide(ahead, next, SAME_PLACE);
}

function boxAt(path: readonly PlateBoxSample[], t: number): Rect | null {
    const index = path.findIndex((sample) => sample.t >= t);
    if (index < 0) return null;
    const next = path[index]!;
    const previous = path[index - 1];
    if (!previous || next.t === t) return next;
    const span = next.t - previous.t;
    if (span > MAX_PAUSE_SEC) {
        if (t - previous.t <= EDGE_SLACK_SEC) return previous;
        return next.t - t <= EDGE_SLACK_SEC ? next : null;
    }
    return mixBox(previous, next, (t - previous.t) / span);
}

function boxesDuring(placed: Placed, other: Placed): Rect[] {
    const path = pathOf(placed);
    if (path.length === 0) return [{ x: placed.boxX, y: placed.boxY, w: placed.boxW, h: placed.boxH }];
    const during = path.filter(
        (sample) => sample.t >= other.startSec - MAX_GAP_SEC && sample.t <= other.endSec + MAX_GAP_SEC,
    );
    return during.length > 0 ? during : [placed.startSec < other.startSec ? path[path.length - 1]! : path[0]!];
}

function pathOf(placed: Placed): PlateBoxSample[] {
    return (placed.boxHistory ?? []).filter((sample) => sample.w > 0 && sample.h > 0);
}

function textsOf(...values: Array<string | null | undefined>): string[] {
    return [...new Set(values.map((value) => compactPlateText(value ?? "")).filter(Boolean))];
}

/** Misreadings of one sign often differ in several characters or keep only a part. */
function areSimilar(a: string, b: string): boolean {
    const shorter = Math.min(a.length, b.length);
    if (shorter < 4) return false;
    if (a.includes(b) || b.includes(a)) return true;
    return plateDistance(a, b) <= Math.max(1, Math.floor(Math.max(a.length, b.length) / 3));
}
