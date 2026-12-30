import type { DistanceSegment, VehicleSample, VehicleTrack } from "./estimate.js";

/** Narrows stored segments; malformed ones are dropped. */
export function readSegments(value: unknown): DistanceSegment[] {
    if (!Array.isArray(value)) return [];
    const segments: DistanceSegment[] = [];
    for (const entry of value as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const segment = (entry as unknown[]).flatMap((item) => {
            const { t, meters } = (item ?? {}) as { t?: unknown; meters?: unknown };
            return typeof t === "number" &&
                typeof meters === "number" &&
                Number.isFinite(t) &&
                Number.isFinite(meters) &&
                meters > 0
                ? [{ t, meters }]
                : [];
        });
        if (segment.length > 0) segments.push(segment);
    }
    return segments;
}

/** Narrows stored vehicle paths; malformed samples are dropped. */
export function readVehicles(value: unknown): VehicleTrack[] {
    if (!Array.isArray(value)) return [];
    const tracks: VehicleTrack[] = [];
    for (const entry of value as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const track = (entry as unknown[]).filter(
            (item): item is VehicleSample =>
                Array.isArray(item) && item.length === 5 && item.every((part) => Number.isFinite(part)),
        );
        if (track.length > 0) tracks.push(track);
    }
    return tracks;
}
