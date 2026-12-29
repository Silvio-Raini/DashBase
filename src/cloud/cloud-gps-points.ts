import { hasAccelData } from "../events.js";
import { forwardFillBearingsIfAllZero, freezeStationaryBearings, haversineKm, isValidGpsFix } from "../parser.js";
import type { GpsRecord } from "../parsers/types.js";
import type { TripEvent } from "../events.js";

const POINT_CAP = 20_000;

export interface CloudGpsPoint {
    lat: number;
    lon: number;
    t: number;
    /** Camera-measured speed; absent when the recording has none. */
    speedMps?: number;
    bearingDeg?: number;
    accelXg?: number;
    accelYg?: number;
    accelZg?: number;
}

export interface CloudOverlayEvent {
    offsetSec: number;
    kind: "brake";
    severity: number;
}

/** Clip-relative points for Freischalten so a trimmed export keeps the track. */
export function clipTripGpsPoints(
    trip: { startUtc: number; durationSec?: number; records: readonly GpsRecord[] },
    startSec: number,
    endSec: number | null,
): CloudGpsPoint[] {
    const span = endSec ?? trip.durationSec;
    if (span == null || !Number.isFinite(span)) return [];
    const origin = trip.startUtc + startSec;
    const until = trip.startUtc + span;
    const points: CloudGpsPoint[] = [];
    for (const record of trip.records) {
        if (!isValidGpsFix(record)) continue;
        if (record.unixSeconds < origin - 0.001 || record.unixSeconds > until + 0.001) continue;
        points.push({
            lat: record.lat,
            lon: record.lon,
            t: Math.max(0, record.unixSeconds - origin),
            ...(isMeasuredSpeed(record) ? { speedMps: record.speedMs } : {}),
            bearingDeg: record.bearingDeg,
            // Brake events need |G|; keep the sample so library clips stay detectable.
            accelXg: record.accelXg,
            accelYg: record.accelYg,
            accelZg: record.accelZg,
        });
        if (points.length >= POINT_CAP) break;
    }
    return points;
}

/** Clip-relative detected events for Freischalten / library reopen. */
export function clipTripEvents(
    trip: { startUtc: number; durationSec?: number; events: readonly TripEvent[] },
    startSec: number,
    endSec: number | null,
): CloudOverlayEvent[] {
    const span = endSec ?? trip.durationSec;
    if (span == null || !Number.isFinite(span)) return [];
    const until = startSec + span;
    const events: CloudOverlayEvent[] = [];
    for (const event of trip.events) {
        if (event.kind !== "brake") continue;
        if (event.relSec < startSec - 0.001 || event.relSec > until + 0.001) continue;
        events.push({
            offsetSec: Math.max(0, event.relSec - startSec),
            kind: "brake",
            severity: event.severity,
        });
    }
    return events;
}

/** Drops fixes that sit outside the video window (stream-copies can keep the full original track). */
export function trimRecordsToVideo(records: readonly GpsRecord[], startUtc: number, durationSec: number): GpsRecord[] {
    if (!(durationSec > 0)) return [...records];
    const end = startUtc + durationSec;
    return records.filter((record) => record.unixSeconds >= startUtc - 0.05 && record.unixSeconds <= end + 0.05);
}

export function recordsFromCloudPoints(
    points: readonly CloudGpsPoint[],
    opts: {
        startUtc: number;
        durationSec: number;
        mp4Filename: string;
        videoKey: string;
        assetId: string;
    },
): GpsRecord[] {
    const until = opts.durationSec > 0 ? opts.durationSec + 0.05 : Number.POSITIVE_INFINITY;
    const records: GpsRecord[] = [];
    let hasMeasuredSpeed = false;
    let hasBearing = false;
    for (const point of points) {
        if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon) || !Number.isFinite(point.t)) continue;
        if (point.lat === 0 && point.lon === 0) continue;
        if (Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180 || point.t < 0) continue;
        if (point.t > until) continue;
        const speedMps =
            Number.isFinite(point.speedMps) && (point.speedMps as number) >= 0 ? point.speedMps : undefined;
        const bearingDeg = Number.isFinite(point.bearingDeg) ? point.bearingDeg : undefined;
        if (speedMps !== undefined) hasMeasuredSpeed = true;
        if (bearingDeg !== undefined && bearingDeg !== 0) hasBearing = true;
        records.push({
            unixSeconds: opts.startUtc + point.t,
            active: true,
            lat: point.lat,
            lon: point.lon,
            bearingDeg: bearingDeg ?? 0,
            speedMs: speedMps ?? 0,
            speedSource: speedMps !== undefined ? "measured" : "unavailable",
            accelXg: Number.isFinite(point.accelXg) ? (point.accelXg as number) : 0,
            accelYg: Number.isFinite(point.accelYg) ? (point.accelYg as number) : 0,
            accelZg: Number.isFinite(point.accelZg) ? (point.accelZg as number) : 0,
            mp4Filename: opts.mp4Filename,
            videoKey: opts.videoKey,
            externalTrack: true,
            externalTrackKey: `cloud:${opts.assetId}`,
        });
        if (records.length >= POINT_CAP) break;
    }
    if (!hasMeasuredSpeed) estimateIntervalSpeeds(records);
    if (!hasBearing) forwardFillBearingsIfAllZero(records);
    freezeStationaryBearings(records);
    return records;
}

function isMeasuredSpeed(record: GpsRecord): boolean {
    return (
        record.speedSource !== "unavailable" && record.speedSource !== "estimated" && Number.isFinite(record.speedMs)
    );
}

export function cloudPointsHaveAccel(points: readonly CloudGpsPoint[]): boolean {
    return points.some(
        (point) =>
            (Number.isFinite(point.accelXg) && Math.abs(point.accelXg as number) > 0.001) ||
            (Number.isFinite(point.accelYg) && Math.abs(point.accelYg as number) > 0.001) ||
            (Number.isFinite(point.accelZg) && Math.abs(point.accelZg as number) > 0.001),
    );
}

export { hasAccelData };

function estimateIntervalSpeeds(records: GpsRecord[]): void {
    for (let i = 0; i < records.length; i++) {
        const cur = records[i]!;
        const next = records[i + 1];
        if (!next) {
            if (i > 0) cur.speedMs = records[i - 1]!.speedMs;
            continue;
        }
        const dt = next.unixSeconds - cur.unixSeconds;
        if (dt <= 0) {
            cur.speedMs = 0;
            continue;
        }
        cur.speedMs = (haversineKm(cur.lat, cur.lon, next.lat, next.lon) * 1000) / dt;
        cur.speedSource = "estimated";
    }
}
