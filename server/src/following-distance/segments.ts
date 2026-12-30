import type { DistanceSample, DistanceSegment, VehicleKind, VehicleSample, VehicleTrack } from "./estimate.js";

const KINDS: readonly unknown[] = ["car", "motorcycle", "bus", "truck"] satisfies VehicleKind[];

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Narrows stored segments; malformed ones are dropped. */
export function readSegments(value: unknown): DistanceSegment[] {
    if (!Array.isArray(value)) return [];
    const segments: DistanceSegment[] = [];
    for (const entry of value as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const segment = (entry as unknown[]).flatMap((item): DistanceSample[] => {
            const { t, meters, x, y } = (item ?? {}) as Record<string, unknown>;
            return isNumber(t) && isNumber(meters) && meters > 0 && isNumber(x) && isNumber(y)
                ? [{ t, meters, x, y }]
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
        const { kind, samples } = (entry ?? {}) as Record<string, unknown>;
        if (!KINDS.includes(kind) || !Array.isArray(samples)) continue;
        const kept = (samples as unknown[]).filter(
            (item): item is VehicleSample => Array.isArray(item) && item.length === 5 && item.every(isNumber),
        );
        if (kept.length > 0) tracks.push({ kind: kind as VehicleKind, samples: kept });
    }
    return tracks;
}
