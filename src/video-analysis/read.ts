import {
    type AnalysisBox,
    type AnalysisFrame,
    type AnalysisPoint,
    type ConstructionLine,
    type DetectedLane,
    type DetectedObject,
    LANE_DIRECTIONS,
    type LaneChange,
    LANE_SHAPES,
    LANE_STYLES,
    LIGHT_STATES,
    type MarkingGeometry,
    type RoadGeometry,
    type RoadMarking,
    SIGNAL_DIRECTIONS,
    SIGNAL_SIDES,
    SOLID_LINE_STATUSES,
    type SolidLine,
    STOP_LINE_STATUSES,
    type StopLine,
    type TurnSignal,
    VEHICLE_TYPES,
    type VideoAnalysis,
    YIELD_LINE_STATUSES,
    YIELD_LINE_TYPES,
    type YieldLine,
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
        const solidLines = listOf(f.solidLines, solidLineOf);
        const turnSignals = listOf(f.turnSignals, turnSignalOf);
        const stopLines = listOf(f.stopLines, stopLineOf);
        const yieldLines = listOf(f.yieldLines, yieldLineOf);
        const constructionLines = listOf(f.constructionLines, constructionLineOf);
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
            ...(solidLines.length > 0 ? { solidLines } : {}),
            ...(turnSignals.length > 0 ? { turnSignals } : {}),
            ...(stopLines.length > 0 ? { stopLines } : {}),
            ...(yieldLines.length > 0 ? { yieldLines } : {}),
            ...(constructionLines.length > 0 ? { constructionLines } : {}),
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

function boxOf(raw: unknown): AnalysisBox | null {
    if (!isTuple(raw, 4)) return null;
    const [x, y, w, h] = raw as unknown as AnalysisBox;
    return w > 0 && h > 0 ? [x, y, w, h] : null;
}

function objectOf({ id, box: raw, confidence }: Fields): DetectedObject | null {
    const box = boxOf(raw);
    if (typeof id !== "string" || !box) return null;
    return { id, box, confidence: isNumber(confidence) ? confidence : 0 };
}

function solidLineOf(item: Fields): SolidLine | null {
    const points = pointsOf(item.points);
    const status = oneOf(SOLID_LINE_STATUSES, item.status);
    if (typeof item.id !== "string" || points.length < 2 || !status) return null;
    const crossingBox = boxOf(item.crossingBox);
    return { id: item.id, points, status, ...(crossingBox ? { crossingBox } : {}) };
}

function turnSignalOf(item: Fields): TurnSignal | null {
    const vehicleBox = boxOf(item.vehicleBox);
    const blinkerBox = boxOf(item.blinkerBox);
    const direction = oneOf(SIGNAL_DIRECTIONS, item.direction);
    if (typeof item.id !== "string" || typeof item.vehicleId !== "string") return null;
    if (!vehicleBox || !blinkerBox || !direction) return null;
    const laneChange = laneChangeOf(fieldsOf(item.laneChange));
    return {
        id: item.id,
        vehicleId: item.vehicleId,
        vehicleBox,
        blinkerBox,
        direction,
        isActive: item.isActive !== false,
        confidence: isNumber(item.confidence) ? item.confidence : 0,
        ...(isNumber(item.durationSec) ? { durationSec: item.durationSec } : {}),
        ...(laneChange ? { laneChange } : {}),
    };
}

function laneChangeOf(item: Fields): LaneChange | null {
    const targetLaneDirection = oneOf(SIGNAL_SIDES, item.targetLaneDirection);
    const pathPoints = pointsOf(item.pathPoints);
    if (!targetLaneDirection || pathPoints.length < 2) return null;
    const zone = pointsOf(item.targetZone);
    return { targetLaneDirection, pathPoints, targetZone: zone.length >= 3 ? zone : [] };
}

function markingGeometryOf({ id, points, shape, confidence }: Fields): MarkingGeometry | null {
    if (typeof id !== "string") return null;
    const kind = oneOf(LANE_SHAPES, shape);
    const kept = pointsOf(points);
    if (kept.length < (kind === "polygon" ? 3 : 2)) return null;
    return { id, points: kept, ...(kind ? { shape: kind } : {}), confidence: isNumber(confidence) ? confidence : 0 };
}

function stopLineOf(item: Fields): StopLine | null {
    const geometry = markingGeometryOf(item);
    const status = item.status === undefined ? "clear" : oneOf(STOP_LINE_STATUSES, item.status);
    return geometry && status ? { ...geometry, status } : null;
}

function yieldLineOf(item: Fields): YieldLine | null {
    const geometry = markingGeometryOf(item);
    const type = item.type === undefined ? "dashed" : oneOf(YIELD_LINE_TYPES, item.type);
    const status = item.status === undefined ? "clear" : oneOf(YIELD_LINE_STATUSES, item.status);
    return geometry && type && status ? { ...geometry, type, status } : null;
}

function constructionLineOf(item: Fields): ConstructionLine | null {
    const geometry = markingGeometryOf(item);
    if (!geometry) return null;
    const zone = pointsOf(item.conflictZone);
    return {
        ...geometry,
        hasConflictWithLegacyMarking: item.hasConflictWithLegacyMarking === true,
        ...(zone.length >= 3 ? { conflictZone: zone } : {}),
    };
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
