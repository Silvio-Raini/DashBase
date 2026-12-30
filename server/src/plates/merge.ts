import { regionFields } from "./details.js";
import { compactPlateText } from "./format.js";
import { iouOf } from "./geometry.js";
import { simplifyHistory } from "./history.js";
import type { Rect } from "./image.js";
import { type RecognizedTrack, SURE_TRACK_CONFIDENCE } from "./recognize.js";
import { MIN_READ_WIDTH_PX, type PlateTrack } from "./track.js";
import type { AutomaticPlateReading, PlateBoxSample } from "./types.js";
import { plateDistance } from "./vote.js";

/** Tracks of one plate closer than this form one sighting. */
const MAX_SIGHTING_GAP_SEC = 5;

interface Vehicle {
    lead: RecognizedTrack;
    tracks: RecognizedTrack[];
}

/**
 * Joins tracks of the same plate into one vehicle with a shared track id and
 * returns one reading per sighting, so each keeps its own span and box.
 */
export function mergeTracks(tracks: readonly RecognizedTrack[]): AutomaticPlateReading[] {
    const vehicles: Vehicle[] = [];
    const isSure = (track: RecognizedTrack) => Number(track.confidence >= SURE_TRACK_CONFIDENCE);
    // A sure reading leads even when a guess has more crops.
    const ranked = [...tracks].sort(
        (a, b) => isSure(b) - isSure(a) || b.readings.length - a.readings.length || b.confidence - a.confidence,
    );
    for (const track of ranked) {
        const home = vehicles.find((vehicle) => belongsTo(vehicle, track));
        if (!home) {
            vehicles.push({ lead: track, tracks: [track] });
            continue;
        }
        home.tracks.push(track);
        if (!home.lead.countryCode && track.countryCode && track.compact === home.lead.compact) {
            home.lead = { ...track, confidence: Math.max(track.confidence, home.lead.confidence) };
        }
    }
    for (const vehicle of vehicles) vehicle.tracks.sort((a, b) => startOf(a) - startOf(b));
    vehicles.sort((a, b) => startOf(a.tracks[0]!) - startOf(b.tracks[0]!) || a.lead.best.box.x - b.lead.best.box.x);

    const readings: AutomaticPlateReading[] = [];
    vehicles.forEach((vehicle, index) => {
        const trackId = `t${index + 1}`;
        const region =
            vehicle.lead.region ??
            vehicle.tracks.find((track) => track.region && track.compact === vehicle.lead.compact)?.region ??
            null;
        const fields = regionFields(region);
        for (const sighting of sightings(vehicle.tracks)) {
            const best = sighting.reduce((a, b) => (b.best.quality.score > a.best.quality.score ? b : a)).best.box;
            const history = simplifyHistory(readableSpan(joinPaths(sighting.map((track) => track.track))));
            readings.push({
                number: vehicle.lead.plate,
                country: vehicle.lead.countryCode,
                city: fields.regionName,
                confidence: Math.round(vehicle.lead.confidence * 1000) / 1000,
                startSec: history[0]!.t,
                endSec: history[history.length - 1]!.t,
                boxX: best.x,
                boxY: best.y,
                boxW: best.w,
                boxH: best.h,
                ...fields,
                countryCode: vehicle.lead.countryCode,
                rawPlate: vehicle.lead.rawPlate,
                trackId,
                boxHistory: history,
            });
        }
    });
    return readings.sort((a, b) => a.startSec - b.startSec || a.boxX - b.boxX);
}

function belongsTo(vehicle: Vehicle, track: RecognizedTrack): boolean {
    const { lead } = vehicle;
    if (lead.countryCode && track.countryCode && lead.countryCode !== track.countryCode) return false;
    const distance = plateDistance(lead.compact, track.compact);
    if (distance === 0) return true;
    // A near miss joins only when it is weaker and never on screen together.
    const isGuess = track.confidence < SURE_TRACK_CONFIDENCE && lead.confidence >= SURE_TRACK_CONFIDENCE;
    if (distance > (isGuess ? 2 : 1) || track.compact.length < 5) return false;
    if (track.readings.length > 2 && track.confidence >= lead.confidence) return false;
    return vehicle.tracks.every((other) => endOf(other) < startOf(track) || endOf(track) < startOf(other));
}

function sightings(tracks: readonly RecognizedTrack[]): RecognizedTrack[][] {
    const out: RecognizedTrack[][] = [];
    let end = Number.NEGATIVE_INFINITY;
    for (const track of tracks) {
        const current = out[out.length - 1];
        if (current && startOf(track) - end <= MAX_SIGHTING_GAP_SEC) current.push(track);
        else out.push([track]);
        end = Math.max(end, endOf(track));
    }
    return out;
}

/** Drops the approach and departure while the plate is too small to read. */
function readableSpan(history: PlateBoxSample[]): PlateBoxSample[] {
    const isReadable = (sample: PlateBoxSample) => sample.w >= MIN_READ_WIDTH_PX;
    const first = history.findIndex(isReadable);
    if (first < 0) return history;
    let last = history.length - 1;
    while (!isReadable(history[last]!)) last -= 1;
    return history.slice(first, last + 1);
}

/**
 * One path through the tracks of a sighting. Where tracks overlap in time,
 * the part between detections wins over a path that was only followed.
 */
function joinPaths(tracks: readonly PlateTrack[]): PlateBoxSample[] {
    const spans = tracks.map(seenOf);
    const joined: PlateBoxSample[] = [];
    let coveredUntil = Number.NEGATIVE_INFINITY;
    tracks.forEach((track, index) => {
        const span = spans[index]!;
        const nextStart = Math.min(...spans.slice(index + 1).map((other) => other.startSec));
        let until = coveredUntil;
        for (const sample of track.samples) {
            if (sample.t <= coveredUntil) continue;
            if (sample.t > span.endSec && sample.t >= nextStart) break;
            joined.push(sample);
            until = sample.t;
        }
        coveredUntil = until;
    });
    return joined;
}

function seenOf(track: PlateTrack): { startSec: number; endSec: number } {
    return track.seen ?? { startSec: track.samples[0]!.t, endSec: track.samples[track.samples.length - 1]!.t };
}

function startOf(track: RecognizedTrack): number {
    return seenOf(track.track).startSec;
}

function endOf(track: RecognizedTrack): number {
    return seenOf(track.track).endSec;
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
            const overlap = overlapDuring(row, reading);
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
        // The owner's own number counts too: a better reader may now agree with it.
        const unused = kept.filter(
            (row) =>
                !claimed.has(row.id) &&
                timesOverlap(row, reading) &&
                (compactPlateText(row.autoNumber) === compact ||
                    (row.number !== undefined && compactPlateText(row.number) === compact)),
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
    number?: string;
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

/** A long sighting's single box may sit elsewhere; compare where the boxes were at that time. */
function overlapDuring(row: CorrectionTarget, reading: AutomaticPlateReading): number {
    let best = boxIou(row, reading);
    const target: Rect = { x: row.boxX, y: row.boxY, w: row.boxW, h: row.boxH };
    for (const sample of reading.boxHistory ?? []) {
        if (sample.t < row.startSec - 0.5 || sample.t > row.endSec + 0.5) continue;
        best = Math.max(best, iouOf(target, sample));
    }
    return best;
}
