import {
    cumulativeDistanceKm,
    findNearestIndex,
    findNearestPositionIndex,
    GPS_POSITION_TOLERANCE_SEC,
    type GpsRecord,
} from "../parser.js";
import { contentToWallUtc, type Trip } from "../trips.js";
import { mapPositionAt } from "./map-position.js";
import { speedEndHoldAt } from "./timeline-end-hold.js";

export type FixState = "ok" | "lost" | "none";

export interface PlayerMetricsData {
    record: GpsRecord | null;
    fix: FixState;
    distanceKm: number | null;
}

let distanceCache = new WeakMap<GpsRecord[], Float64Array>();

/** Readout values stay sample-based while fix visibility follows the map marker:
 *  mapPositionAt decides both, so the readout never shows a fix in a dropout
 *  where the marker is hidden. */
export function resolvePlayerMetrics(records: GpsRecord[], targetUnix: number): PlayerMetricsData {
    if (!Number.isFinite(targetUnix)) return { record: null, fix: "none", distanceKm: null };
    const nearestIndex = findNearestIndex(records, targetUnix);
    if (nearestIndex < 0) return { record: null, fix: "none", distanceKm: null };
    const nearest = records[nearestIndex]!;
    const position = mapPositionAt(records, targetUnix);
    if (!position) {
        const isNear = Math.abs(nearest.unixSeconds - targetUnix) <= GPS_POSITION_TOLERANCE_SEC;
        return { record: isNear ? nearest : null, fix: isNear ? "lost" : "none", distanceKm: null };
    }
    const positionIndex = findNearestPositionIndex(records, targetUnix);
    const record = records[positionIndex];
    if (!record) return { record: nearest, fix: "lost", distanceKm: null };
    let cumulative = distanceCache.get(records);
    if (!cumulative) {
        cumulative = cumulativeDistanceKm(records);
        distanceCache.set(records, cumulative);
    }
    const reading = position.speedSource
        ? { ...record, speedMs: position.speedMs, speedSource: position.speedSource }
        : record;
    return { record: reading, fix: "ok", distanceKm: cumulative[positionIndex] ?? 0 };
}

/** Readout at a footage position. Inside the tail the timeline holds to the
 *  video end, it reads the same held sample the curve draws. */
export function resolveTripPlayerMetrics(
    trip: Pick<Trip, "records" | "timeline">,
    contentSec: number,
): PlayerMetricsData {
    const hold = speedEndHoldAt(trip.records, trip.timeline, contentSec);
    if (!hold) return resolvePlayerMetrics(trip.records, contentToWallUtc(trip.timeline, contentSec));
    const held = trip.records[hold.index]!;
    const metrics = resolvePlayerMetrics(trip.records, held.unixSeconds);
    const { record } = metrics;
    if (metrics.fix !== "ok" || !record) return metrics;
    if (record.speedMs === held.speedMs && record.speedSource === held.speedSource) return metrics;
    // Channels sharing the last instant: the curve ends on the later one.
    return { ...metrics, record: { ...record, speedMs: held.speedMs, speedSource: held.speedSource } };
}

export function _resetForTests(): void {
    distanceCache = new WeakMap();
}
