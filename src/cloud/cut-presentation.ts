import type { GpsRecord } from "../parsers/types.js";
import { applyRegroup } from "../ui/apply-regroup.js";
import { state } from "../ui/state.js";
import { frameChannels, tripAllCandidates, type Trip, type VideoCandidate } from "../trips.js";
import { recordsForVisibleCut, type VisibleCut } from "./visible-cut.js";

interface OriginalCandidate {
    durationSec: number;
    wallDurationSec: number | null;
    records: GpsRecord[];
}

let originals = new Map<VideoCandidate, OriginalCandidate>();
let presentedCut: VisibleCut | null = null;

/** Restores the original file length, then drops the snapshot. */
export function clearCutPresentation(): void {
    if (originals.size > 0) restoreOriginals();
    originals = new Map();
    presentedCut = null;
}

/** True while library playback is showing the stored cut instead of the file. */
export function isCutPresented(): boolean {
    return presentedCut !== null;
}

/**
 * Library playback uses the stored cut as the trip. Export and re-trim restore
 * the original file length, GPS and media offsets.
 */
export function presentCloudTrip(cut: VisibleCut | null): void {
    snapshotOriginals();
    restoreOriginals();
    presentedCut = cut;
    if (cut) applyCut(cut);
    applyRegroup(currentCandidates());
    if (cut) applyMediaOffsets(cut.startSec);
}

function snapshotOriginals(): void {
    if (originals.size > 0) return;
    for (const candidate of currentCandidates()) {
        originals.set(candidate, {
            durationSec: candidate.durationSec,
            wallDurationSec: candidate.wallDurationSec,
            records: candidate.records.map((record) => ({ ...record })),
        });
    }
}

function restoreOriginals(): void {
    for (const [candidate, original] of originals) {
        candidate.durationSec = original.durationSec;
        candidate.wallDurationSec = original.wallDurationSec;
        candidate.records = original.records.map((record) => ({ ...record }));
    }
}

function applyCut(cut: VisibleCut): void {
    const span = cut.endSec - cut.startSec;
    for (const candidate of currentCandidates()) {
        candidate.durationSec = span;
        if (candidate.wallDurationSec != null) candidate.wallDurationSec = span;
        candidate.records = recordsForVisibleCut(candidate.records, candidate.startUtc, cut);
    }
}

function applyMediaOffsets(startSec: number): void {
    for (const trip of state.trips) {
        setTripMediaOffset(trip, startSec);
    }
}

function setTripMediaOffset(trip: Trip, startSec: number): void {
    for (const frame of trip.frames) {
        const offsets = frame.mediaOffsetSec ?? {};
        for (const channel of frameChannels(frame)) {
            offsets[channel] = startSec;
        }
        frame.mediaOffsetSec = offsets;
    }
}

function currentCandidates(): VideoCandidate[] {
    const seen = new Set<VideoCandidate>();
    const candidates: VideoCandidate[] = [];
    for (const trip of state.trips) {
        for (const candidate of tripAllCandidates(trip)) {
            if (seen.has(candidate)) continue;
            seen.add(candidate);
            candidates.push(candidate);
        }
    }
    return candidates;
}
