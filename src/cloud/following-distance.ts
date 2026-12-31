// Estimated distance to the vehicle ahead, as the server stores it
// (server/src/following-distance/estimate.ts).

export interface DistanceReading {
    meters: number;
    /** Middle of the lower edge of the vehicle ahead, in shares of the frame. */
    x: number;
    y: number;
}

export interface DistanceSample extends DistanceReading {
    /** Seconds in the original file. */
    t: number;
}

/** An unbroken stretch of estimates. Outside every segment the distance is unknown. */
export type DistanceSegment = readonly DistanceSample[];

/** The last sample of a segment stands for the step it was measured in. */
const HOLD_SEC = 0.5;

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export type DistanceFacing = "front" | "rear";

/** Camera the server measured. Older answers without the field count as front. */
export function readDistanceFacing(body: unknown): DistanceFacing {
    return (body as { facing?: unknown } | null)?.facing === "rear" ? "rear" : "front";
}

/** Narrows the response of `GET /api/assets/:id/following-distance`. */
export function readDistanceSegments(body: unknown): DistanceSegment[] {
    const segments = (body as { segments?: unknown } | null)?.segments;
    if (!Array.isArray(segments)) return [];
    const out: DistanceSegment[] = [];
    for (const entry of segments as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const segment: DistanceSample[] = [];
        for (const item of entry as unknown[]) {
            const { t, meters, x, y } = (item ?? {}) as Record<string, unknown>;
            if (!isNumber(t) || !isNumber(meters) || meters <= 0 || !isNumber(x) || !isNumber(y)) continue;
            if (segment.length > 0 && t <= segment[segment.length - 1]!.t) continue;
            segment.push({ t, meters, x, y });
        }
        if (segment.length > 0) out.push(segment);
    }
    return out;
}

/** The estimate at `fileSec`, or null when there is no reliable one. */
export function distanceAt(segments: readonly DistanceSegment[], fileSec: number): DistanceReading | null {
    for (const segment of segments) {
        const first = segment[0];
        const last = segment[segment.length - 1];
        if (!first || !last || fileSec < first.t) continue;
        if (fileSec >= last.t) {
            if (fileSec < last.t + HOLD_SEC) return last;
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
        const share = (fileSec - a.t) / (b.t - a.t);
        const mix = (from: number, to: number) => from + (to - from) * share;
        return { meters: mix(a.meters, b.meters), x: mix(a.x, b.x), y: mix(a.y, b.y) };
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
export interface VehicleTrack {
    /** The detector's class: car, motorcycle, bus or truck. */
    kind: string;
    samples: readonly VehicleSample[];
}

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
        const { kind, samples } = (entry ?? {}) as { kind?: unknown; samples?: unknown };
        if (typeof kind !== "string" || !Array.isArray(samples)) continue;
        const track: VehicleSample[] = [];
        for (const item of samples as unknown[]) {
            if (!Array.isArray(item) || item.length !== 5 || !item.every((part) => Number.isFinite(part))) continue;
            const [t, x, y, w, h] = item as number[];
            if (w! <= 0 || h! <= 0) continue;
            if (track.length > 0 && t! <= track[track.length - 1]![0]) continue;
            track.push([t!, x!, y!, w!, h!]);
        }
        if (track.length > 0) out.push({ kind, samples: track });
    }
    return out;
}

/** Boxes of the vehicles recognized at `fileSec`. */
export function vehiclesAt(tracks: readonly VehicleTrack[], fileSec: number): VehicleBox[] {
    const boxes: VehicleBox[] = [];
    for (const { samples: track } of tracks) {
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

export interface Point {
    x: number;
    y: number;
}

export interface Size {
    w: number;
    h: number;
}

/** Room between the label and the edges of the picture or the line's end. */
const LABEL_MARGIN = 4;
/** Visible line wanted on each side of a label centered on it. */
const LABEL_CLEARANCE = 12;

/**
 * Top left corner of the label of a line from `from` to `to`. The label sits
 * on the middle of the line. A line too short for that carries the label
 * beside it, so neither the line nor the vehicle disappears behind it.
 */
export function distanceLabelAt(from: Point, to: Point, label: Size, area: Size): Point {
    const midX = (from.x + to.x) / 2;
    const midY = (from.y + to.y) / 2;
    const fits = Math.abs(from.y - to.y) >= label.h + 2 * LABEL_CLEARANCE;
    const left = fits ? midX - label.w / 2 : Math.max(from.x, to.x) + LABEL_CLEARANCE;
    const inside = (value: number, size: number, room: number) =>
        Math.max(LABEL_MARGIN, Math.min(value, room - size - LABEL_MARGIN));
    return { x: inside(left, label.w, area.w), y: inside(midY - label.h / 2, label.h, area.h) };
}
