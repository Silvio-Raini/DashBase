export interface GpsPoint {
    lat: number;
    lon: number;
    t: number;
}

const POINT_CAP = 20_000;

/** Reads GPX track points and NMEA RMC sentences from text or from a video head. */
export function parseGpsText(bytes: Uint8Array): GpsPoint[] {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const points = parseGpx(text);
    if (points.length > 0) return cap(points);
    return cap(parseNmea(text));
}

function parseGpx(text: string): GpsPoint[] {
    const points: { lat: number; lon: number; at: number | null }[] = [];
    const pattern = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/gi;
    for (const match of text.matchAll(pattern)) {
        const lat = Number(match[1]?.match(/\blat="([^"]+)"/i)?.[1]);
        const lon = Number(match[1]?.match(/\blon="([^"]+)"/i)?.[1]);
        if (!usable(lat, lon)) continue;
        const stamp = match[2]?.match(/<time>([^<]+)<\/time>/i)?.[1];
        const at = stamp ? Date.parse(stamp) : Number.NaN;
        points.push({ lat, lon, at: Number.isFinite(at) ? at : null });
    }
    if (points.length === 0) return [];
    const origin = points.find((point) => point.at != null)?.at ?? null;
    return points.map((point, index) => ({
        lat: point.lat,
        lon: point.lon,
        t: origin != null && point.at != null ? (point.at - origin) / 1000 : index,
    }));
}

function parseNmea(text: string): GpsPoint[] {
    const points: { lat: number; lon: number; at: number | null }[] = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line.includes("RMC")) continue;
        const fields = line.replace(/^\$/, "").split(",");
        if (fields.length < 7 || fields[2] !== "A") continue;
        const lat = nmeaCoord(fields[3] ?? "", fields[4] ?? "");
        const lon = nmeaCoord(fields[5] ?? "", fields[6] ?? "");
        if (lat == null || lon == null || !usable(lat, lon)) continue;
        points.push({ lat, lon, at: null });
    }
    return points.map((point, index) => ({ lat: point.lat, lon: point.lon, t: index }));
}

function nmeaCoord(raw: string, hemisphere: string): number | null {
    if (!raw || !hemisphere) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    const degrees = Math.floor(value / 100);
    const minutes = value - degrees * 100;
    const signed = degrees + minutes / 60;
    return hemisphere === "S" || hemisphere === "W" ? -signed : signed;
}

function usable(lat: number, lon: number): boolean {
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function cap(points: GpsPoint[]): GpsPoint[] {
    if (points.length <= POINT_CAP) return points;
    const stride = Math.ceil(points.length / POINT_CAP);
    const kept: GpsPoint[] = [];
    for (let i = 0; i < points.length; i += stride) {
        const point = points[i];
        if (point) kept.push(point);
    }
    return kept;
}

/** Highest camera-measured speed, or null when the track carries none. */
export function maxMeasuredSpeedMps(points: readonly { speedMps?: number }[]): number | null {
    let max: number | null = null;
    for (const point of points) {
        if (point.speedMps === undefined || !Number.isFinite(point.speedMps)) continue;
        if (max === null || point.speedMps > max) max = point.speedMps;
    }
    return max;
}

/** Points inside [startSec, endSec] with `t` made relative to startSec; a null end keeps the rest. */
export function shiftPoints<T extends { t: number }>(
    points: readonly T[],
    startSec: number,
    endSec: number | null,
): T[] {
    return points
        .filter((point) => point.t >= startSec - 0.001 && (endSec == null || point.t <= endSec + 0.001))
        .map((point) => ({ ...point, t: Math.max(0, point.t - startSec) }));
}

interface TrackPoint {
    lat: number;
    lon: number;
    t: number;
    speedMps?: number;
    bearingDeg?: number;
}

const SAME_PLACE_M = 30;
const SAME_PLACE_WINDOW_SEC = 60;

/**
 * Track for an approved clip from its original's track. A stored clip track
 * that sits where the original was at the same time is replaced by the cut.
 * One that does not was shifted by the reviewer's GPS sync: it keeps its
 * timing and takes speed and bearing from the original at the same place.
 */
export function clipTrackFromParent<T extends TrackPoint>(
    parent: readonly T[],
    startSec: number,
    endSec: number | null,
    stored: readonly T[],
): T[] {
    const cut = shiftPoints(parent, startSec, endSec);
    if (stored.length === 0 || followsParent(stored, parent, startSec)) return cut;
    return stored.map((point) => {
        const twin = nearestPlace(parent, point, startSec);
        if (!twin) return point;
        const next = { ...point };
        if (twin.speedMps !== undefined) next.speedMps = twin.speedMps;
        if (twin.bearingDeg !== undefined) next.bearingDeg = twin.bearingDeg;
        return next;
    });
}

function followsParent(stored: readonly TrackPoint[], parent: readonly TrackPoint[], startSec: number): boolean {
    const gaps: number[] = [];
    for (const point of stored) {
        const twin = nearestTime(parent, point.t + startSec);
        if (twin) gaps.push(haversine(point.lat, point.lon, twin.lat, twin.lon));
    }
    if (gaps.length === 0) return false;
    gaps.sort((a, b) => a - b);
    return (gaps[Math.floor(gaps.length / 2)] ?? Number.POSITIVE_INFINITY) <= SAME_PLACE_M;
}

function nearestTime<T extends TrackPoint>(points: readonly T[], t: number): T | null {
    let best: T | null = null;
    for (const point of points) {
        if (Math.abs(point.t - t) > 1) continue;
        if (!best || Math.abs(point.t - t) < Math.abs(best.t - t)) best = point;
    }
    return best;
}

function nearestPlace<T extends TrackPoint>(points: readonly T[], target: TrackPoint, startSec: number): T | null {
    let best: T | null = null;
    let bestM = SAME_PLACE_M;
    for (const point of points) {
        if (Math.abs(point.t - (target.t + startSec)) > SAME_PLACE_WINDOW_SEC) continue;
        const meters = haversine(point.lat, point.lon, target.lat, target.lon);
        if (meters <= bestM) {
            best = point;
            bestM = meters;
        }
    }
    return best;
}

export function trackDistanceM(points: GpsPoint[]): number {
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1];
        const next = points[i];
        if (!prev || !next) continue;
        total += haversine(prev.lat, prev.lon, next.lat, next.lon);
    }
    return total;
}

function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const radius = 6_371_000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
}
