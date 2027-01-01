import {
    type AnalysisBox,
    type AnalysisFrame,
    type AnalysisPoint,
    type ConstructionLine,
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

const MAX_ANALYSIS_FRAMES = 36_000;
const MAX_ITEMS = 100;
const MAX_POINTS = 200;
const MAX_ATTRIBUTES = 20;
const MAX_SIDE = 16_384;
const MAX_FPS = 1000;
const MAX_SECONDS = 24 * 3600;
const MAX_TEXT = 64;

export type AnalysisCheck = { isValid: true; analysis: VideoAnalysis } | { isValid: false; path: string };

class InvalidField extends Error {
    constructor(readonly path: string) {
        super("invalid analysis");
    }
}

type Fields = Record<string, unknown>;

interface Size {
    width: number;
    height: number;
}

/**
 * Checks an analysis and copies only the known fields. `videoId` of the
 * result is always `assetId`. Missing categories count as empty, an unknown
 * vehicle type as `other`. Coordinates slightly outside the frame are clamped.
 */
export function checkAnalysis(input: unknown, assetId: string): AnalysisCheck {
    try {
        const root = fieldsOf(input, "");
        if (root.videoId !== undefined && typeof root.videoId !== "string") throw new InvalidField("videoId");
        const fps = numberIn(root.fps, 0, MAX_FPS, "fps");
        if (fps <= 0) throw new InvalidField("fps");
        const size = { width: side(root.width, "width"), height: side(root.height, "height") };
        let previous = -1;
        const frames = listOf(root.frames, MAX_ANALYSIS_FRAMES, "frames").map((raw, i) => {
            const frame = frameOf(raw, size, `frames[${i}]`);
            if (frame.t <= previous) throw new InvalidField(`frames[${i}].t`);
            previous = frame.t;
            return frame;
        });
        return { isValid: true, analysis: { videoId: assetId, fps, ...size, frames } };
    } catch (err) {
        if (err instanceof InvalidField) return { isValid: false, path: err.path };
        throw err;
    }
}

function frameOf(raw: unknown, size: Size, path: string): AnalysisFrame {
    const f = fieldsOf(raw, path);
    const items = <T extends { id: string }>(key: string, read: (item: Fields, at: string) => T): T[] => {
        if (f[key] === undefined || f[key] === null) return [];
        const seen = new Set<string>();
        return listOf(f[key], MAX_ITEMS, `${path}.${key}`).map((entry, i) => {
            const at = `${path}.${key}[${i}]`;
            const item = read(fieldsOf(entry, at), at);
            if (seen.has(item.id)) throw new InvalidField(`${at}.id`);
            seen.add(item.id);
            return item;
        });
    };
    const object = (item: Fields, at: string): DetectedObject => ({
        id: idOf(item.id, `${at}.id`),
        box: boxOf(item.box, size, `${at}.box`),
        confidence: numberIn(item.confidence, 0, 1, `${at}.confidence`),
    });
    const frame: AnalysisFrame = {
        t: numberIn(f.t, 0, MAX_SECONDS, `${path}.t`),
        pedestrians: items("pedestrians", object),
        cyclists: items("cyclists", object),
        vehicles: items("vehicles", (item, at) => {
            const type = textOf(item.type, `${at}.type`);
            return { ...object(item, at), type: VEHICLE_TYPES.find((known) => known === type) ?? "other" };
        }),
        trafficSigns: items("trafficSigns", (item, at) => ({
            ...object(item, at),
            ...(isAbsent(item.label) ? {} : { label: textOf(item.label, `${at}.label`) }),
        })),
        trafficLights: items("trafficLights", (item, at) => ({
            ...object(item, at),
            state: isAbsent(item.state) ? "unknown" : oneOf(LIGHT_STATES, item.state, `${at}.state`),
        })),
        lanes: items("lanes", (item, at) => ({
            ...geometryOf(item, size, at),
            direction: oneOf(LANE_DIRECTIONS, item.direction, `${at}.direction`),
        })),
    };
    if (f.drivableArea !== undefined && f.drivableArea !== null) {
        frame.drivableArea = pointsOf(f.drivableArea, 3, size, `${path}.drivableArea`);
    }
    const markings = items("roadMarkings", (item, at): RoadMarking => {
        const kind = textOf(item.kind, `${at}.kind`);
        if (!/^[a-z][a-z0-9_]*$/.test(kind)) throw new InvalidField(`${at}.kind`);
        return {
            ...geometryOf(item, size, at),
            kind,
            ...(isAbsent(item.attributes) ? {} : { attributes: attributesOf(item.attributes, `${at}.attributes`) }),
        };
    });
    if (markings.length > 0) frame.roadMarkings = markings;
    const solidLines = items(
        "solidLines",
        (item, at): SolidLine => ({
            id: idOf(item.id, `${at}.id`),
            points: pointsOf(item.points, 2, size, `${at}.points`),
            status: oneOf(SOLID_LINE_STATUSES, item.status, `${at}.status`),
            ...(isAbsent(item.crossingBox) ? {} : { crossingBox: boxOf(item.crossingBox, size, `${at}.crossingBox`) }),
        }),
    );
    if (solidLines.length > 0) frame.solidLines = solidLines;
    const turnSignals = items("turnSignals", (item, at): TurnSignal => {
        if (!isAbsent(item.isActive) && typeof item.isActive !== "boolean") throw new InvalidField(`${at}.isActive`);
        return {
            id: idOf(item.id, `${at}.id`),
            vehicleId: idOf(item.vehicleId, `${at}.vehicleId`),
            vehicleBox: boxOf(item.vehicleBox, size, `${at}.vehicleBox`),
            blinkerBox: boxOf(item.blinkerBox, size, `${at}.blinkerBox`),
            direction: oneOf(SIGNAL_DIRECTIONS, item.direction, `${at}.direction`),
            isActive: item.isActive !== false,
            confidence: numberIn(item.confidence, 0, 1, `${at}.confidence`),
            ...(isAbsent(item.durationSec)
                ? {}
                : { durationSec: numberIn(item.durationSec, 0, MAX_SECONDS, `${at}.durationSec`) }),
            ...(isAbsent(item.laneChange)
                ? {}
                : { laneChange: laneChangeOf(item.laneChange, size, `${at}.laneChange`) }),
        };
    });
    if (turnSignals.length > 0) frame.turnSignals = turnSignals;
    const stopLines = items(
        "stopLines",
        (item, at): StopLine => ({
            ...markingOf(item, size, at),
            status: isAbsent(item.status) ? "clear" : oneOf(STOP_LINE_STATUSES, item.status, `${at}.status`),
        }),
    );
    if (stopLines.length > 0) frame.stopLines = stopLines;
    const yieldLines = items(
        "yieldLines",
        (item, at): YieldLine => ({
            ...markingOf(item, size, at),
            type: isAbsent(item.type) ? "dashed" : oneOf(YIELD_LINE_TYPES, item.type, `${at}.type`),
            status: isAbsent(item.status) ? "clear" : oneOf(YIELD_LINE_STATUSES, item.status, `${at}.status`),
        }),
    );
    if (yieldLines.length > 0) frame.yieldLines = yieldLines;
    const constructionLines = items("constructionLines", (item, at): ConstructionLine => {
        const conflict = item.hasConflictWithLegacyMarking;
        if (!isAbsent(conflict) && typeof conflict !== "boolean") {
            throw new InvalidField(`${at}.hasConflictWithLegacyMarking`);
        }
        const zone = item.conflictZone;
        const hasZone = !isAbsent(zone) && !(Array.isArray(zone) && zone.length === 0);
        return {
            ...markingOf(item, size, at),
            hasConflictWithLegacyMarking: conflict === true,
            ...(hasZone ? { conflictZone: pointsOf(zone, 3, size, `${at}.conflictZone`) } : {}),
        };
    });
    if (constructionLines.length > 0) frame.constructionLines = constructionLines;
    return frame;
}

function laneChangeOf(raw: unknown, size: Size, at: string): LaneChange {
    const item = fieldsOf(raw, at);
    const zone = item.targetZone;
    const hasZone = !isAbsent(zone) && !(Array.isArray(zone) && zone.length === 0);
    return {
        targetLaneDirection: oneOf(SIGNAL_SIDES, item.targetLaneDirection, `${at}.targetLaneDirection`),
        pathPoints: pointsOf(item.pathPoints, 2, size, `${at}.pathPoints`),
        targetZone: hasZone ? pointsOf(zone, 3, size, `${at}.targetZone`) : [],
    };
}

function markingOf(item: Fields, size: Size, at: string): MarkingGeometry {
    const shape = isAbsent(item.shape) ? undefined : oneOf(LANE_SHAPES, item.shape, `${at}.shape`);
    return {
        id: idOf(item.id, `${at}.id`),
        points: pointsOf(item.points, shape === "polygon" ? 3 : 2, size, `${at}.points`),
        ...(shape ? { shape } : {}),
        confidence: numberIn(item.confidence, 0, 1, `${at}.confidence`),
    };
}

function geometryOf(item: Fields, size: Size, at: string): RoadGeometry {
    const shape = isAbsent(item.shape) ? undefined : oneOf(LANE_SHAPES, item.shape, `${at}.shape`);
    const points = pointsOf(item.points, shape === "polygon" ? 3 : 2, size, `${at}.points`);
    return {
        id: idOf(item.id, `${at}.id`),
        points,
        ...(shape ? { shape } : {}),
        ...(isAbsent(item.style) ? {} : { style: oneOf(LANE_STYLES, item.style, `${at}.style`) }),
        ...(isAbsent(item.confidence) ? {} : { confidence: numberIn(item.confidence, 0, 1, `${at}.confidence`) }),
    };
}

function pointsOf(input: unknown, min: number, size: Size, at: string): AnalysisPoint[] {
    const raw = listOf(input, MAX_POINTS, at);
    if (raw.length < min) throw new InvalidField(at);
    return raw.map((point, i): AnalysisPoint => {
        const where = `${at}[${i}]`;
        const [x, y] = tuple(point, 2, where);
        return [coordinate(x!, size.width, where), coordinate(y!, size.height, where)];
    });
}

function attributesOf(raw: unknown, at: string): Record<string, string | number | boolean> {
    const entries = Object.entries(fieldsOf(raw, at));
    if (entries.length > MAX_ATTRIBUTES) throw new InvalidField(at);
    return Object.fromEntries(
        entries.map(([key, value]) => {
            if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) throw new InvalidField(at);
            const where = `${at}.${key}`;
            if (typeof value === "boolean") return [key, value];
            if (typeof value === "number") return [key, numberIn(value, -1e9, 1e9, where)];
            return [key, textOf(value, where)];
        }),
    );
}

function boxOf(raw: unknown, size: Size, at: string): AnalysisBox {
    const [x, y, w, h] = tuple(raw, 4, at) as [number, number, number, number];
    if (w <= 0 || h <= 0) throw new InvalidField(at);
    const left = coordinate(x, size.width, at);
    const top = coordinate(y, size.height, at);
    const right = coordinate(x + w, size.width, at);
    const bottom = coordinate(y + h, size.height, at);
    if (right <= left || bottom <= top) throw new InvalidField(at);
    return [left, top, right - left, bottom - top];
}

/** Detectors and lane fits often reach a little past the frame. */
function coordinate(value: number, side: number, at: string): number {
    const slack = side / 2;
    if (value < -slack || value > side + slack) throw new InvalidField(at);
    return Math.min(side, Math.max(0, value));
}

function tuple(raw: unknown, length: number, at: string): number[] {
    if (!Array.isArray(raw) || raw.length !== length) throw new InvalidField(at);
    return raw.map((value) => numberIn(value, -1e6, 1e6, at));
}

function side(raw: unknown, at: string): number {
    const value = numberIn(raw, 1, MAX_SIDE, at);
    if (!Number.isInteger(value)) throw new InvalidField(at);
    return value;
}

function isAbsent(raw: unknown): boolean {
    return raw === undefined || raw === null || raw === "";
}

function idOf(raw: unknown, at: string): string {
    return typeof raw === "number" && Number.isFinite(raw) ? String(raw) : textOf(raw, at);
}

function textOf(raw: unknown, at: string): string {
    if (typeof raw !== "string") throw new InvalidField(at);
    const text = raw.trim();
    // Postgres rejects NUL and lone surrogates in jsonb.
    if (text.length === 0 || text.length > MAX_TEXT || /[\p{Cc}\p{Cs}]/u.test(text)) {
        throw new InvalidField(at);
    }
    return text;
}

function oneOf<T extends string>(options: readonly T[], raw: unknown, at: string): T {
    const found = options.find((option) => option === raw);
    if (!found) throw new InvalidField(at);
    return found;
}

function numberIn(raw: unknown, min: number, max: number, at: string): number {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max) throw new InvalidField(at);
    return raw;
}

function listOf(raw: unknown, max: number, at: string): unknown[] {
    if (!Array.isArray(raw) || raw.length > max) throw new InvalidField(at);
    return raw;
}

function fieldsOf(raw: unknown, at: string): Fields {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InvalidField(at);
    return raw as Fields;
}

/** The frames without their empty categories, as stored. `checkAnalysis` restores them. */
export function compactFrames(frames: readonly AnalysisFrame[]): Partial<AnalysisFrame>[] {
    return frames.map(
        (frame) =>
            Object.fromEntries(
                Object.entries(frame).filter(([, value]) => !Array.isArray(value) || value.length > 0),
            ) as Partial<AnalysisFrame>,
    );
}
