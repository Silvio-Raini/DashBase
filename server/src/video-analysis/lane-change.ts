// Predicts from a turn signal and the vehicle's movement which neighboring
// lane the vehicle is about to enter.

import { medianOf } from "../following-distance/plate-scale.js";
import { slopeOf } from "./lane-tracks.js";
import {
    areaAt,
    clamp,
    footprint,
    lineX,
    metersAt,
    type RoadLayout,
    type RoadLine,
    TYPICAL_LANE_M,
    toPoint,
    vanishAt,
    type VehiclePath,
    type VehicleSample,
    widthOf,
} from "./road-layout.js";
import type { AnalysisPoint, LaneChange, SignalSide } from "./types.js";

/** Plausible widths of a lane, in meters. */
const MIN_LANE_M = 2.2;
const MAX_LANE_M = 5.5;
/** Lateral speed against the signal, in vehicle widths per second, that contradicts it. */
const AGAINST_SPEED = 0.15;
const TREND_SEC = 1.5;
/** A vehicle whose middle is this close to the line, in vehicle widths, is already changing. */
const ON_LINE = 0.35;
/** How far ahead the path reaches, as a factor of the vehicle's distance. */
const AHEAD = 2;
const BEHIND = 0.6;
const PATH_POINTS = 8;
const ZONE_POINTS = 4;
/** Share of the episode in which a target lane must be found. */
const MIN_FOUND_SHARE = 0.5;
/** Or this long, since a vehicle may keep signaling after it crossed. */
const ENOUGH_FOUND_SEC = 1.5;
/** Vehicles that grow or shrink this fast, in 1/s, are likely parked or oncoming. */
const MAX_GROWTH = 0.35;

interface Plan {
    index: number;
    /** Middle of the target lane relative to the vehicle, in vehicle widths. */
    shift: number;
    /** Width of the target lane in vehicle widths. */
    width: number;
    /** Column where the lane's border meets the horizon. */
    aim: number;
}

/**
 * The expected lane change per frame index for one episode of signaling.
 * Empty when there is no lane on that side or the vehicle moves the other way.
 */
export function predictLaneChange(
    layout: RoadLayout,
    vehicle: VehiclePath,
    side: SignalSide,
    samples: readonly VehicleSample[],
): Map<number, LaneChange> {
    const out = new Map<number, LaneChange>();
    if (samples.length === 0 || vehicle.direction === "opposite") return out;
    const sign = side === "left" ? -1 : 1;

    if (!vehicle.direction) {
        const growth = slopeOf(
            samples.map((s) => s.t),
            samples.map((s) => Math.log(s.w * s.h) / 2),
        );
        const isDriving = samples.filter((s) => layout.isMoving(s.index)).length > samples.length / 2;
        if (isDriving && Math.abs(growth) > MAX_GROWTH) return out;
    }

    const plans: Plan[] = [];
    for (const s of samples) {
        if (s.bottom < vanishAt(layout, s.index)[1] + 0.02) continue;
        const plan = planAt(layout, vehicle, s, sign);
        if (plan) plans.push(plan);
    }
    const needed = Math.min(samples.length * MIN_FOUND_SHARE, ENOUGH_FOUND_SEC / layout.stepSec);
    if (plans.length === 0 || plans.length < needed) return out;

    // Once the vehicle has crossed into the target lane the maneuver is over.
    let done = Number.POSITIVE_INFINITY;
    for (let i = 1; i < plans.length; i += 1) {
        const a = plans[i - 1]!;
        const b = plans[i]!;
        if (Math.abs(b.shift) - Math.abs(a.shift) > 0.8 && Math.abs(a.shift) < 1.2) {
            done = b.index;
            break;
        }
    }
    const kept = plans.filter((p) => p.index < done);

    for (const s of samples) {
        const [center, horizon] = vanishAt(layout, s.index);
        if (s.index >= done || s.bottom < horizon + 0.02) continue;
        if (lateralSpeed(layout, vehicle, s) * sign < -AGAINST_SPEED) continue;
        // Neighbors fill single frames without lines and steady the target.
        const around = kept.filter((p) => Math.abs(p.index - s.index) * layout.stepSec <= 1.01);
        if (around.length === 0) continue;
        const foot = footprint(s, vehicle.type, center);
        const shift = medianOf(around.map((p) => p.shift)) * foot.w;
        const width = medianOf(around.map((p) => p.width)) * foot.w;
        const aim = medianOf(around.map((p) => p.aim));
        out.set(s.index, shapeOf(layout, horizon, side, [foot.x, s.bottom], foot.x + shift, width, aim));
    }
    return out;
}

function planAt(layout: RoadLayout, vehicle: VehiclePath, s: VehicleSample, sign: number): Plan | null {
    const frame = layout.frames[s.index]!;
    const [cx, horizon] = vanishAt(layout, s.index);
    const foot = footprint(s, vehicle.type, cx);
    const y = s.bottom;
    // The vehicle's own size is the better ruler at its row.
    const m = widthOf(vehicle.type) / foot.w;
    const meters = layout.vanish ? (m + metersAt(layout, s.index, y)) / 2 : m;
    const typical = TYPICAL_LANE_M / meters;
    const lines = frame.lines
        .filter((l) => y > l.top - (l.bottom - l.top) * 0.8 && y < l.bottom + 0.1)
        .map((l) => ({ l, x: lineX(l, y), gap: (lineX(l, y) - foot.x) * sign }))
        .sort((a, b) => a.gap - b.gap);
    const k = lines.findIndex((e) => e.gap > -ON_LINE * foot.w);
    if (k < 0) return null;
    const border = lines[k]!;
    if (border.gap * meters > MAX_LANE_M) return null;
    const back = lines[k - 1];
    const own = back ? (border.gap - back.gap) * meters : TYPICAL_LANE_M;
    const ownWidth = own >= MIN_LANE_M && own <= MAX_LANE_M ? own / meters : typical;

    let width = 0;
    const outer = lines.slice(k + 1).find((e) => (e.gap - border.gap) * meters >= MIN_LANE_M);
    if (outer && (outer.gap - border.gap) * meters <= MAX_LANE_M) {
        width = outer.gap - border.gap;
    } else {
        // Measured a little nearer, where the vehicle does not hide the road.
        const row = Math.min(0.98, Math.max(y, border.l.top) + (y - horizon) * 0.25);
        const span = areaAt(frame.area, row);
        if (span) {
            const edge = lineX(border.l, row);
            const room = ((sign < 0 ? edge - span[0] : span[1] - edge) * (y - horizon)) / (row - horizon);
            if (room * meters >= MIN_LANE_M) width = Math.min(room, ownWidth);
        }
        // A dashed line promises a lane beyond it even where the mask misses it.
        if (width === 0 && border.l.style === "dashed" && !outer) width = ownWidth;
    }
    if (width === 0) return null;
    const target = border.x + (sign * width) / 2;
    return {
        index: s.index,
        shift: (target - foot.x) / foot.w,
        width: width / foot.w,
        // A short or bent line may point far off.
        aim: clamp(border.x - leanOf(border.l, y) * (y - horizon), cx - 0.15, cx + 0.15),
    };
}

function leanOf(line: RoadLine, y: number): number {
    const d = Math.max(0.02, (line.bottom - line.top) / 2);
    return (lineX(line, y + d) - lineX(line, y)) / d;
}

/** Lateral speed in vehicle widths per second, relative to a nearby line or else in the picture. */
function lateralSpeed(layout: RoadLayout, vehicle: VehiclePath, s: VehicleSample): number {
    const [center, horizon] = vanishAt(layout, s.index);
    const around = vehicle.samples.filter((p) => Math.abs(p.t - s.t) <= TREND_SEC);
    if (around.length < 3) return 0;
    const w = medianOf(around.map((p) => footprint(p, vehicle.type, center).w));
    const reference = layout.frames[s.index]!.lines.filter((l) =>
        around.every((p) => layout.frames[p.index]!.lines.some((o) => o.id === l.id)),
    ).sort((a, b) => Math.abs(lineX(a, s.bottom) - s.x) - Math.abs(lineX(b, s.bottom) - s.x))[0];
    const offsets = around.map((p) => {
        const x = footprint(p, vehicle.type, center).x;
        const line = reference && layout.frames[p.index]!.lines.find((o) => o.id === reference.id);
        const depth = Math.max(0.02, p.bottom - horizon) / Math.max(0.02, s.bottom - horizon);
        return (x - (line ? lineX(line, p.bottom) : center)) / depth / w;
    });
    return slopeOf(
        around.map((p) => p.t),
        offsets,
    );
}

function shapeOf(
    layout: RoadLayout,
    horizon: number,
    side: SignalSide,
    from: AnalysisPoint,
    target: number,
    width: number,
    aim: number,
): LaneChange {
    const depth = from[1] - horizon;
    // Ahead of the camera vehicles drive away; behind it they come closer.
    const reach = layout.facing === "front" ? AHEAD : BEHIND;
    const endDepth = Math.min(depth / reach, 0.98 - horizon);
    // The target lane converges with the line it borders.
    const along = (d: number) => aim + (target - aim) * (d / depth);
    const at = (k: number): AnalysisPoint => {
        const d = depth + (endDepth - depth) * k;
        // Leaving sideways early keeps the path clear of the vehicle; the
        // last stretch runs straight along the lane.
        const m = Math.min(1, k / 0.7);
        const ease = 1 - (1 - m) ** 2;
        const offset = (from[0] - target) * (d / depth) * (1 - ease);
        return [along(d) + offset, horizon + d];
    };
    const pathPoints = Array.from({ length: PATH_POINTS }, (_, i) => toPoint(at(i / (PATH_POINTS - 1)), layout));
    const near = depth + (endDepth - depth) * 0.35;
    const far = clamp(endDepth + (endDepth - depth) * 0.3, depth * 0.35, 0.99 - horizon);
    const edge = (sideSign: number) =>
        Array.from({ length: ZONE_POINTS }, (_, i) => {
            const d = near + ((far - near) * i) / (ZONE_POINTS - 1);
            return toPoint([along(d) + sideSign * 0.42 * width * (d / depth), horizon + d], layout);
        });
    return { targetLaneDirection: side, pathPoints, targetZone: [...edge(-1), ...edge(1).reverse()] };
}
