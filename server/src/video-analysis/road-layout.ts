// Reads the lanes and vehicles of finished analysis frames in one geometry,
// for the modules that judge maneuvers.

import { CAR_WIDTH_M, HEAVY_WIDTH_M, MOTORCYCLE_WIDTH_M } from "../following-distance/calibration.js";
import { medianOf } from "../following-distance/plate-scale.js";
import type { CameraFacing } from "./analyzer.js";
import { type MovingVehicle, motionOf, UNDIRECTED_LANE } from "./lane-tracks.js";
import type {
    AnalysisBox,
    AnalysisFrame,
    AnalysisPoint,
    LaneDirection,
    LaneStyle,
    RoadGeometry,
    VehicleType,
} from "./types.js";

/** Kinds in `roadMarkings` that run along the road and bound a lane. */
const LANE_KINDS = new Set([UNDIRECTED_LANE, "center_line", "double_solid_line"]);
/** Kinds that name a line between lanes outright. */
const DIVIDER_KINDS = new Set(["center_line", "double_solid_line"]);

/** A lane line in shares of the frame, from near to far. */
export interface RoadLine {
    id: string;
    points: AnalysisPoint[];
    /** The points as stored. */
    source: AnalysisPoint[];
    top: number;
    bottom: number;
    style?: LaneStyle;
    direction?: LaneDirection;
    /** Known by its kind to separate lanes. */
    isDivider?: boolean;
}

export interface RoadFrame {
    t: number;
    /** From left to right. */
    lines: RoadLine[];
    area?: AnalysisPoint[];
    /** Where the lines of this frame meet, steadied over its neighbors. */
    vanish: AnalysisPoint | null;
}

export interface VehicleSample {
    index: number;
    t: number;
    box: AnalysisBox;
    /** Middle and lower edge in shares of the frame. */
    x: number;
    bottom: number;
    /** Shares of the frame width. */
    w: number;
    h: number;
    /** Another vehicle overlaps much of the box, so its extent is doubtful. */
    isCrowded?: boolean;
}

export interface VehiclePath {
    id: string;
    type: VehicleType;
    samples: VehicleSample[];
    /** Known only from how the vehicle moved. */
    direction: LaneDirection | null;
}

export interface RoadLayout {
    width: number;
    height: number;
    facing: CameraFacing;
    stepSec: number;
    /** Where the road vanishes, in shares of the frame. */
    vanish: AnalysisPoint | null;
    frames: RoadFrame[];
    vehicles: VehiclePath[];
    isMoving: (index: number) => boolean;
    /** Meters across the road per share of the frame width, one frame height below the horizon. */
    metersPerDepth: number;
}

const DEFAULT_HORIZON = 0.5;
const VANISH_SEC = 2;
export const TYPICAL_LANE_M = 3.3;
/** Width of a lane over its depth below the horizon, both in shares of the frame, when no vehicle tells. */
const LANE_PER_DEPTH = 1.5;

export function layoutOf(
    frames: readonly AnalysisFrame[],
    options: { width: number; height: number; facing: CameraFacing; isMoving?: (index: number) => boolean },
): RoadLayout {
    const { width, height, facing } = options;
    const isMoving = options.isMoving ?? (() => true);
    const steps = frames.slice(1).map((f, i) => f.t - frames[i]!.t);
    const stepSec = steps.length > 0 ? medianOf(steps) : 0.5;
    const share = ([x, y]: AnalysisPoint): AnalysisPoint => [x / width, y / height];

    const road = frames.map((frame): RoadFrame => {
        const lines: RoadLine[] = [];
        const add = (g: RoadGeometry, direction?: LaneDirection, kind?: string) => {
            if (g.shape === "polygon" || g.points.length < 2 || lines.some((l) => l.id === g.id)) return;
            let points = g.points.map(share);
            if (points[0]![1] < points[points.length - 1]![1]) points = points.reverse();
            const bottom = points[0]![1];
            const top = points[points.length - 1]![1];
            if (bottom - top < 0.02) return;
            const style = g.style ?? (kind === "double_solid_line" ? "solid" : undefined);
            lines.push({
                id: g.id,
                points,
                source: g.points,
                top,
                bottom,
                ...(style ? { style } : {}),
                ...(direction ? { direction } : {}),
                ...(kind && DIVIDER_KINDS.has(kind) ? { isDivider: true } : {}),
            });
        };
        for (const lane of frame.lanes) add(lane, lane.direction);
        for (const marking of frame.roadMarkings ?? [])
            if (LANE_KINDS.has(marking.kind)) add(marking, undefined, marking.kind);
        if (lines.length > 1) {
            const row = (Math.max(...lines.map((l) => l.top)) + Math.min(...lines.map((l) => l.bottom))) / 2;
            lines.sort((a, b) => lineX(a, row) - lineX(b, row));
        }
        return {
            t: frame.t,
            lines,
            vanish: null,
            ...(frame.drivableArea ? { area: frame.drivableArea.map(share) } : {}),
        };
    });

    const paths = new Map<string, VehiclePath>();
    frames.forEach((frame, index) => {
        for (const { id, type, box } of frame.vehicles) {
            let path = paths.get(id);
            if (!path) {
                path = { id, type, samples: [], direction: null };
                paths.set(id, path);
            }
            const [x, y, w, h] = box;
            path.samples.push({
                index,
                t: frame.t,
                box,
                x: (x + w / 2) / width,
                bottom: (y + h) / height,
                w: w / width,
                h: h / width,
            });
        }
    });
    const vehicles = [...paths.values()];
    markCrowded(vehicles);
    for (const path of vehicles) {
        if (path.type === "motorcycle") continue;
        const moving: MovingVehicle = {
            scale: widthOf(path.type) / CAR_WIDTH_M,
            // `motionOf` counts time in steps of equal length.
            samples: path.samples.map((s) => ({ ...s, index: Math.round(s.t / stepSec) })),
        };
        const byStep = new Map(path.samples.map((s) => [Math.round(s.t / stepSec), s.index]));
        path.direction = motionOf(moving, stepSec, facing, (i) => isMoving(byStep.get(i) ?? 0))?.direction ?? null;
    }
    const meetings = road.map(meetingOf);
    const vanish = middleOf(meetings, 3);
    if (vanish) {
        const reach = Math.max(1, Math.round(VANISH_SEC / stepSec));
        road.forEach((frame, i) => {
            frame.vanish = middleOf(meetings.slice(Math.max(0, i - reach), i + reach + 1), 1) ?? vanish;
        });
    }
    const layout = { width, height, facing, stepSec, vanish, frames: road, vehicles, isMoving, metersPerDepth: 0 };
    layout.metersPerDepth = scaleOf(layout);
    return layout;
}

function markCrowded(vehicles: readonly VehiclePath[]): void {
    const byIndex = new Map<number, VehicleSample[]>();
    for (const v of vehicles) {
        if (v.type === "motorcycle") continue;
        for (const s of v.samples) {
            const list = byIndex.get(s.index) ?? [];
            list.push(s);
            byIndex.set(s.index, list);
        }
    }
    for (const list of byIndex.values()) {
        for (let i = 0; i < list.length; i += 1) {
            for (let j = i + 1; j < list.length; j += 1) {
                const a = list[i]!;
                const b = list[j]!;
                const w = Math.min(a.box[0] + a.box[2], b.box[0] + b.box[2]) - Math.max(a.box[0], b.box[0]);
                const h = Math.min(a.box[1] + a.box[3], b.box[1] + b.box[3]) - Math.max(a.box[1], b.box[1]);
                if (w <= 0 || h <= 0) continue;
                const smaller = Math.min(a.box[2] * a.box[3], b.box[2] * b.box[3]);
                // A nearer vehicle may hide one far behind it without either box being wrong.
                const isLevel =
                    Math.abs(a.box[1] + a.box[3] - b.box[1] - b.box[3]) < Math.min(a.box[3], b.box[3]) * 0.5;
                if (isLevel && w * h > smaller * 0.5) {
                    a.isCrowded = true;
                    b.isCrowded = true;
                }
            }
        }
    }
}

function scaleOf(layout: RoadLayout): number {
    const seen: number[] = [];
    for (const v of layout.vehicles) {
        if (v.type === "motorcycle") continue;
        for (const s of v.samples) {
            const [center, horizon] = vanishAt(layout, s.index);
            const depth = s.bottom - horizon;
            if (depth < 0.04 || s.w < 0.03 || !isInside(s) || s.h / s.w < 0.6) continue;
            seen.push((widthOf(v.type) / footprint(s, v.type, center).w) * depth);
        }
    }
    const fallback = TYPICAL_LANE_M / LANE_PER_DEPTH;
    return seen.length >= 5 ? clamp(medianOf(seen), fallback * 0.5, fallback * 2) : fallback;
}

/** Meters across the road per share of the frame width at row `y` of frame `index`. */
export function metersAt(layout: RoadLayout, index: number, y: number): number {
    return layout.metersPerDepth / Math.max(0.01, y - vanishAt(layout, index)[1]);
}

export function widthOf(type: VehicleType): number {
    if (type === "truck" || type === "bus") return HEAVY_WIDTH_M;
    return type === "motorcycle" ? MOTORCYCLE_WIDTH_M : CAR_WIDTH_M;
}

/** Where the road vanishes in frame `index`. */
export function vanishAt(layout: RoadLayout, index: number): AnalysisPoint {
    return layout.frames[index]?.vanish ?? layout.vanish ?? [0.5, DEFAULT_HORIZON];
}

function middleOf(points: readonly (AnalysisPoint | null)[], min: number): AnalysisPoint | null {
    const known = points.filter((p): p is AnalysisPoint => p !== null);
    return known.length >= min ? [medianOf(known.map((p) => p[0])), medianOf(known.map((p) => p[1]))] : null;
}

function meetingOf({ lines }: RoadFrame): AnalysisPoint | null {
    const chord = (l: RoadLine) => {
        const [x0, y0] = l.points[0]!;
        const [x1, y1] = l.points[l.points.length - 1]!;
        const slope = (x0 - x1) / (y0 - y1);
        return { slope, at0: x1 - slope * y1, top: y1 };
    };
    if (lines.length < 2) return null;
    const a = chord(lines[0]!);
    const b = chord(lines[lines.length - 1]!);
    if (b.slope - a.slope < 0.5) return null;
    const y = (a.at0 - b.at0) / (b.slope - a.slope);
    const x = a.at0 + a.slope * y;
    return y > 0.15 && y < 0.85 && y <= Math.min(a.top, b.top) + 0.05 && x > 0.1 && x < 0.9 ? [x, y] : null;
}

/** Column of a line at row `y`, continued straight past its ends. */
export function lineX(line: RoadLine, y: number): number {
    const { points } = line;
    const n = points.length;
    const along = (a: AnalysisPoint, b: AnalysisPoint) =>
        a[1] === b[1] ? a[0] : a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]);
    // A longer lever keeps noise at the ends from throwing the extension off.
    const lever = Math.max(1, Math.round((n - 1) / 2));
    if (y >= line.bottom) return along(points[0]!, points[lever]!);
    if (y <= line.top) return along(points[n - 1]!, points[n - 1 - lever]!);
    for (let i = 1; i < n; i += 1) if (y >= points[i]![1]) return along(points[i - 1]!, points[i]!);
    return points[n - 1]![0];
}

/** Left and right edge of the drivable area at row `y`. */
export function areaAt(area: readonly AnalysisPoint[] | undefined, y: number): [number, number] | null {
    if (!area) return null;
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < area.length; i += 1) {
        const [ax, ay] = area[i]!;
        const [bx, by] = area[(i + 1) % area.length]!;
        if (ay === by || y < Math.min(ay, by) || y > Math.max(ay, by)) continue;
        const x = ax + ((bx - ax) * (y - ay)) / (by - ay);
        left = Math.min(left, x);
        right = Math.max(right, x);
    }
    return right > left ? [left, right] : null;
}

/** Typical height over width of a vehicle seen straight from behind. */
function endView(type: VehicleType): number {
    if (type === "truck" || type === "bus") return 1.2;
    if (type === "van") return 1.05;
    if (type === "tractor") return 1.1;
    return type === "motorcycle" ? 1.8 : 0.82;
}

/**
 * Where a vehicle stands on the road. Seen at an angle, its box also holds
 * the flank, which lies on the side toward the middle of the picture.
 */
export function footprint(s: VehicleSample, type: VehicleType, center: number): { x: number; w: number } {
    const w = Math.min(s.w, Math.max(s.w * 0.55, s.h / endView(type)));
    const extra = s.w - w;
    // Near the middle the excess is more likely an unusual shape.
    const lean = Math.max(-1, Math.min(1, (s.x - center) / 0.15));
    return { x: s.x + (extra / 2) * lean, w: s.w - extra * Math.abs(lean) };
}

export function isInside(s: VehicleSample): boolean {
    return s.x - s.w / 2 > 0.005 && s.x + s.w / 2 < 0.995 && s.bottom < 0.995;
}

export function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function toPoint([x, y]: AnalysisPoint, layout: { width: number; height: number }): AnalysisPoint {
    return [Math.round(clamp(x, 0, 1) * layout.width), Math.round(clamp(y, 0, 1) * layout.height)];
}

/** A box from shares of the frame, kept inside it. */
export function toBox(x: number, y: number, w: number, h: number, layout: { width: number; height: number }) {
    const left = clamp(Math.round(x * layout.width), 0, layout.width - 1);
    const top = clamp(Math.round(y * layout.height), 0, layout.height - 1);
    const box: AnalysisBox = [
        left,
        top,
        clamp(Math.round(w * layout.width), 1, layout.width - left),
        clamp(Math.round(h * layout.height), 1, layout.height - top),
    ];
    return box;
}
