import { detectEvents } from "../events.js";
import { isValidGpsFix } from "../parser.js";
import type { GpsRecord } from "../parsers/types.js";
import { dispatchParseVideoEmbeddedGps } from "../parsers/registry.js";

export interface EmbeddedGpsPoint {
    lat: number;
    lon: number;
    t: number;
    /** Present only when the camera measured it; the client estimates otherwise. */
    speedMps?: number;
    bearingDeg?: number;
    /** Gravity-removed accelerometer, when the format carries one. */
    accelXg?: number;
    accelYg?: number;
    accelZg?: number;
}

export interface EmbeddedEvent {
    offsetSec: number;
    kind: "brake";
    severity: number;
}

export interface EmbeddedTelemetry {
    points: EmbeddedGpsPoint[];
    events: EmbeddedEvent[];
}

const POINT_CAP = 20_000;
const EVENT_CAP = 500;
const ACCEL_EPSILON_G = 0.001;

/**
 * Reads GPS and telemetry embedded in a dashcam recording with the same
 * extractors the editor uses. `t` and event offsets are seconds after the
 * first usable fix.
 */
export async function extractEmbeddedTelemetry(file: File): Promise<EmbeddedTelemetry> {
    const parsed = await dispatchParseVideoEmbeddedGps([
        {
            file: { file, relativePath: file.name },
            role: "video",
            sidecarId: null,
            sidecarMp4: null,
            logExtractorId: null,
        },
    ]);
    if (parsed.records.length === 0 && parsed.errors.length > 0) {
        throw new Error(parsed.errors.map((failure) => failure.message).join("; "));
    }
    const records = [...parsed.records].sort((a, b) => a.unixSeconds - b.unixSeconds);
    const fixes = records.filter(isValidGpsFix);
    const first = fixes[0];
    if (!first) return { points: [], events: [] };
    const origin = first.unixSeconds;
    const points = capPoints(fixes.map((record) => pointOf(record, origin)));
    const events = detectEvents(records, origin)
        .filter((event) => event.relSec >= 0)
        .slice(0, EVENT_CAP)
        .map((event) => ({ offsetSec: event.relSec, kind: event.kind, severity: event.severity }));
    return { points, events };
}

function pointOf(record: GpsRecord, origin: number): EmbeddedGpsPoint {
    const point: EmbeddedGpsPoint = {
        lat: record.lat,
        lon: record.lon,
        t: Math.max(0, record.unixSeconds - origin),
    };
    if (record.speedSource !== "unavailable" && record.speedSource !== "estimated" && Number.isFinite(record.speedMs)) {
        point.speedMps = record.speedMs;
    }
    if (Number.isFinite(record.bearingDeg)) point.bearingDeg = record.bearingDeg;
    const hasAccel =
        Math.abs(record.accelXg) > ACCEL_EPSILON_G ||
        Math.abs(record.accelYg) > ACCEL_EPSILON_G ||
        Math.abs(record.accelZg) > ACCEL_EPSILON_G;
    if (hasAccel) {
        point.accelXg = record.accelXg;
        point.accelYg = record.accelYg;
        point.accelZg = record.accelZg;
    }
    return point;
}

function capPoints(points: EmbeddedGpsPoint[]): EmbeddedGpsPoint[] {
    if (points.length <= POINT_CAP) return points;
    const stride = Math.ceil(points.length / POINT_CAP);
    const kept: EmbeddedGpsPoint[] = [];
    for (let i = 0; i < points.length; i += stride) {
        const point = points[i];
        if (point) kept.push(point);
    }
    return kept;
}
