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
