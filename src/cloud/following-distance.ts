// Estimated distance to the vehicle ahead, as the server stores it
// (server/src/following-distance/estimate.ts).

export interface DistanceSample {
    /** Seconds in the original file. */
    t: number;
    meters: number;
}

/** An unbroken stretch of estimates. Outside every segment the distance is unknown. */
export type DistanceSegment = readonly DistanceSample[];

/** The last sample of a segment stands for the step it was measured in. */
const HOLD_SEC = 0.5;

/** Narrows the response of `GET /api/assets/:id/following-distance`. */
export function readDistanceSegments(body: unknown): DistanceSegment[] {
    const segments = (body as { segments?: unknown } | null)?.segments;
    if (!Array.isArray(segments)) return [];
    const out: DistanceSegment[] = [];
    for (const entry of segments as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const segment: DistanceSample[] = [];
        for (const item of entry as unknown[]) {
            const { t, meters } = (item ?? {}) as { t?: unknown; meters?: unknown };
            if (typeof t !== "number" || typeof meters !== "number") continue;
            if (!Number.isFinite(t) || !Number.isFinite(meters) || meters <= 0) continue;
            if (segment.length > 0 && t <= segment[segment.length - 1]!.t) continue;
            segment.push({ t, meters });
        }
        if (segment.length > 0) out.push(segment);
    }
    return out;
}

/** Meters at `fileSec`, or null when there is no reliable estimate. */
export function distanceAt(segments: readonly DistanceSegment[], fileSec: number): number | null {
    for (const segment of segments) {
        const first = segment[0];
        const last = segment[segment.length - 1];
        if (!first || !last || fileSec < first.t) continue;
        if (fileSec >= last.t) {
            if (fileSec < last.t + HOLD_SEC) return last.meters;
            continue;
        }
        let low = 0;
        let high = segment.length - 1;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (segment[middle]!.t <= fileSec) low = middle;
            else high = middle;
        }
        const a = segment[low]!;
        const b = segment[high]!;
        return a.meters + ((b.meters - a.meters) * (fileSec - a.t)) / (b.t - a.t);
    }
    return null;
}

/** Whole meters. A shown value holds until the estimate is clearly nearer the next one. */
export function roundedDistance(meters: number, shown: number | null): number {
    if (shown !== null && Math.abs(meters - shown) < 0.75) return shown;
    return Math.max(1, Math.round(meters));
}

/** `[t, x, y, w, h]`: seconds of the original file and a box in shares of the frame. */
type VehicleSample = readonly [number, number, number, number, number];
export type VehicleTrack = readonly VehicleSample[];

export interface VehicleBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** The server samples at most this far apart, one missed sample included. */
const MAX_BRIDGE_SEC = 2.5;

/** Narrows the vehicle paths of the same response. */
export function readVehicleTracks(body: unknown): VehicleTrack[] {
    const vehicles = (body as { vehicles?: unknown } | null)?.vehicles;
    if (!Array.isArray(vehicles)) return [];
    const out: VehicleTrack[] = [];
    for (const entry of vehicles as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const track: VehicleSample[] = [];
        for (const item of entry as unknown[]) {
            if (!Array.isArray(item) || item.length !== 5 || !item.every((part) => Number.isFinite(part))) continue;
            const [t, x, y, w, h] = item as number[];
            if (w! <= 0 || h! <= 0) continue;
            if (track.length > 0 && t! <= track[track.length - 1]![0]) continue;
            track.push([t!, x!, y!, w!, h!]);
        }
        if (track.length > 0) out.push(track);
    }
    return out;
}

/** Boxes of the vehicles recognized at `fileSec`. */
export function vehiclesAt(tracks: readonly VehicleTrack[], fileSec: number): VehicleBox[] {
    const boxes: VehicleBox[] = [];
    for (const track of tracks) {
        const first = track[0];
        const last = track[track.length - 1];
        if (!first || !last || fileSec < first[0] || fileSec >= last[0] + HOLD_SEC) continue;
        let low = 0;
        let high = track.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (track[middle]![0] <= fileSec) low = middle;
            else high = middle - 1;
        }
        const a = track[low]!;
        const b = track[low + 1];
        if (b && b[0] - a[0] > MAX_BRIDGE_SEC) continue;
        const share = b ? (fileSec - a[0]) / (b[0] - a[0]) : 0;
        const mix = (i: 1 | 2 | 3 | 4) => (b ? a[i] + (b[i] - a[i]) * share : a[i]);
        boxes.push({ x: mix(1), y: mix(2), w: mix(3), h: mix(4) });
    }
    return boxes;
}
