import { isValidGpsFix } from "../parser.js";
import { dispatchParseVideoEmbeddedGps } from "../parsers/registry.js";

export interface EmbeddedGpsPoint {
    lat: number;
    lon: number;
    t: number;
}

const POINT_CAP = 20_000;

/**
 * Reads GPS embedded in a dashcam recording with the same extractors the
 * editor uses. `t` is seconds after the first usable fix.
 */
export async function extractEmbeddedGps(file: File): Promise<EmbeddedGpsPoint[]> {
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
    const fixes = parsed.records.filter(isValidGpsFix);
    const first = fixes[0];
    if (!first) return [];
    const origin = first.unixSeconds;
    const points = fixes.map((record) => ({
        lat: record.lat,
        lon: record.lon,
        t: Math.max(0, record.unixSeconds - origin),
    }));
    if (points.length <= POINT_CAP) return points;
    const stride = Math.ceil(points.length / POINT_CAP);
    const kept: EmbeddedGpsPoint[] = [];
    for (let i = 0; i < points.length; i += stride) {
        const point = points[i];
        if (point) kept.push(point);
    }
    return kept;
}
