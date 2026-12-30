import {
    type AnalysisBox,
    type AnalysisFrame,
    type AnalysisPoint,
    type DetectedLane,
    type DetectedObject,
    LANE_DIRECTIONS,
    LANE_SHAPES,
    LANE_STYLES,
    LIGHT_STATES,
    type RoadGeometry,
    type RoadMarking,
    VEHICLE_TYPES,
    type VideoAnalysis,
} from "./types.js";

type Fields = Record<string, unknown>;

/**
 * Narrows the response of `GET /api/assets/:id/video-analysis`. The server
 * validates what it stores; malformed entries are dropped here all the same.
 */
export function readVideoAnalysis(body: unknown): VideoAnalysis | null {
    const { videoId, fps, width, height, frames } = fieldsOf(body);
    if (!isPositive(width) || !isPositive(height) || !Array.isArray(frames)) return null;
    const out: AnalysisFrame[] = [];
    for (const raw of frames as unknown[]) {
        const f = fieldsOf(raw);
        if (!isNumber(f.t) || (out.length > 0 && f.t <= out[out.length - 1]!.t)) continue;
        const roadMarkings = listOf(f.roadMarkings, markingOf);
        const drivableArea = pointsOf(f.drivableArea);
        out.push({
            t: f.t,
            pedestrians: listOf(f.pedestrians, objectOf),
            cyclists: listOf(f.cyclists, objectOf),
            vehicles: listOf(f.vehicles, (item) =>
                withObject(item, { type: oneOf(VEHICLE_TYPES, item.type) ?? "other" }),
            ),
            trafficSigns: listOf(f.trafficSigns, (item) =>
                withObject(item, typeof item.label === "string" && item.label ? { label: item.label } : {}),
            ),
            trafficLights: listOf(f.trafficLights, (item) =>
                withObject(item, { state: oneOf(LIGHT_STATES, item.state) ?? "unknown" }),
            ),
            lanes: listOf(f.lanes, laneOf),
            ...(drivableArea.length >= 3 ? { drivableArea } : {}),
            ...(roadMarkings.length > 0 ? { roadMarkings } : {}),
        });
    }
    return {
        videoId: typeof videoId === "string" ? videoId : "",
        fps: isPositive(fps) ? fps : 0,
        width,
        height,
        frames: out,
    };
}

function objectOf({ id, box, confidence }: Fields): DetectedObject | null {
    if (typeof id !== "string" || !isTuple(box, 4)) return null;
    const [x, y, w, h] = box as unknown as AnalysisBox;
    if (w <= 0 || h <= 0) return null;
    return { id, box: [x, y, w, h], confidence: isNumber(confidence) ? confidence : 0 };
}

function withObject<T extends object>(item: Fields, extra: T): (DetectedObject & T) | null {
    const object = objectOf(item);
    return object ? { ...object, ...extra } : null;
}

function geometryOf({ id, points, shape, style, confidence }: Fields): RoadGeometry | null {
    if (typeof id !== "string" || !Array.isArray(points)) return null;
    const kind = oneOf(LANE_SHAPES, shape);
    const line = oneOf(LANE_STYLES, style);
    const kept = pointsOf(points);
    if (kept.length < (kind === "polygon" ? 3 : 2)) return null;
    return {
        id,
        points: kept,
        ...(kind ? { shape: kind } : {}),
        ...(line ? { style: line } : {}),
        ...(isNumber(confidence) ? { confidence } : {}),
    };
}

function pointsOf(raw: unknown): AnalysisPoint[] {
    return Array.isArray(raw) ? (raw as unknown[]).filter((point): point is AnalysisPoint => isTuple(point, 2)) : [];
}

function laneOf(item: Fields): DetectedLane | null {
    const geometry = geometryOf(item);
    const direction = oneOf(LANE_DIRECTIONS, item.direction);
    return geometry && direction ? { ...geometry, direction } : null;
}

function markingOf(item: Fields): RoadMarking | null {
    const geometry = geometryOf(item);
    if (!geometry || typeof item.kind !== "string") return null;
    if (item.attributes === undefined) return { ...geometry, kind: item.kind };
    const attributes: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(fieldsOf(item.attributes))) {
        if (typeof value === "string" || typeof value === "boolean" || isNumber(value)) attributes[key] = value;
    }
    return { ...geometry, kind: item.kind, attributes };
}

function listOf<T>(raw: unknown, read: (item: Fields) => T | null): T[] {
    if (!Array.isArray(raw)) return [];
    const out: T[] = [];
    for (const item of raw as unknown[]) {
        const value = read(fieldsOf(item));
        if (value) out.push(value);
    }
    return out;
}

function oneOf<T extends string>(options: readonly T[], raw: unknown): T | undefined {
    return options.find((option) => option === raw);
}

function isTuple(raw: unknown, length: number): raw is number[] {
    return Array.isArray(raw) && raw.length === length && raw.every(isNumber);
}

function isNumber(raw: unknown): raw is number {
    return typeof raw === "number" && Number.isFinite(raw);
}

function isPositive(raw: unknown): raw is number {
    return isNumber(raw) && raw > 0;
}

function fieldsOf(raw: unknown): Fields {
    return raw && typeof raw === "object" ? (raw as Fields) : {};
}
