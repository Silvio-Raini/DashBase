// Follows lane lines over time and assigns each the direction of its traffic.

import { CAR_WIDTH_M, FOCAL_PER_WIDTH } from "../following-distance/calibration.js";
import { medianOf } from "../following-distance/plate-scale.js";
import type { CameraFacing } from "./analyzer.js";
import { type LaneLine, type RoadScene, xAt } from "./lanes.js";
import type { AnalysisPoint, DetectedLane, LaneDirection, LaneStyle, RoadMarking } from "./types.js";
import { showsFacingEnd } from "./vehicle-view.js";

/** Kind under which lane lines of unknown direction are kept in `roadMarkings`. */
export const UNDIRECTED_LANE = "lane_line";

export interface TrackedLanes {
    lanes: DetectedLane[];
    undirected: RoadMarking[];
}

export interface RoadSample {
    /** Index of the sampled frame. */
    index: number;
    scene: RoadScene;
}

/** A vehicle followed over time, in shares of the frame; `h` is a share of its width. */
export interface MovingVehicle {
    samples: { index: number; x: number; bottom: number; w: number; h: number }[];
    /** Real width over that of a car. */
    scale?: number;
    /** Mean front, rear and side of the crops, when the view model ran. */
    view?: { front: number; rear: number; side: number; crops: number; each: number[][] };
}

interface LineTrack {
    seen: { sample: number; index: number; line: LaneLine }[];
}

const POINTS = 8;
const MAX_MISSED = 2;
const MIN_SIGHTINGS = 3;
/** Seconds around a moment in which observed traffic tells the direction of a lane. */
const MEMORY_SEC = 20;
/** Faster closing than overtaking or passing parked cars usually gives. */
const ONCOMING_MPS = 20;
/** Two sightings alone need a clearer approach. */
const ONCOMING_PAIR_MPS = 25;
/** A few m/s of closing supports a front view. It is not the old 20 m/s gate. */
const SUPPORT_MPS = 4;
/** Beyond this many lane widths the vehicle is past a median or tracks. */
const MAX_NEIGHBOR_WIDTHS = 1.6;
/** Opposite evidence must repeat before a line changes color. */
const MIN_OPPOSITE_EVIDENCE = 2;
const MAX_APPROACH_SEC = 2.5;
const MAX_NEAREST_M = 25;
/** Growth in 1/s that still counts as holding the distance. */
const FOLLOWING_RATE = 0.2;
const MIN_FOLLOW_SEC = 3;
/** Mean deviation of the log size from its trend. */
const MAX_FOLLOW_SCATTER = 0.12;
/** Flatter boxes show a vehicle from the side. */
const MIN_END_VIEW = 0.55;
const CAR_HEIGHT_M = 1.5;
/** Lines closer than this share of the own lane's width bound the same lane. */
const MIN_NEIGHBOR = 0.4;
/** Widest plausible own lane, in shares of the frame width at the reference row. */
const MIN_LANE = 0.15;
const MAX_LANE = 0.9;

/**
 * The lines on both sides of the own lane belong to the own direction. The
 * other lanes take their direction from vehicles seen driving in them: a
 * front view on the oncoming side, or a vehicle that holds its distance.
 * Lines without such evidence stay apart as undirected.
 */
export function trackLanes(
    road: readonly RoadSample[],
    vehicles: readonly MovingVehicle[],
    isMoving: (index: number) => boolean,
    options: { stepSec: number; width: number; height: number; facing: CameraFacing },
): Map<number, TrackedLanes> {
    const out = new Map<number, TrackedLanes>();
    const horizons = road.flatMap(({ scene }) => (scene.horizon === null ? [] : [scene.horizon]));
    if (horizons.length < MIN_SIGHTINGS) return out;
    const horizon = medianOf(horizons);
    const bottoms = road.flatMap(({ scene }) => scene.lines.map((line) => line.bottom));
    const ref = Math.max(horizon + 0.1, Math.min(0.95, medianOf(bottoms) - 0.03));
    const center = headingOf(road, horizon);

    const tracks = link(road, ref).map((track) => steadied(track, road, ref));
    const bySample = road.map(() => [] as Placed[]);
    for (const track of tracks) {
        for (const { sample, line } of track.seen) bySample[sample]!.push({ track, line, slot: 0 });
    }
    for (const lines of bySample) assignSlots(lines, ref, center);
    settleSlots(bySample);

    const evidence = observeTraffic(
        road,
        bySample,
        vehicles,
        isMoving,
        horizon,
        center,
        options.stepSec,
        options.facing,
    );
    const memory = MEMORY_SEC / options.stepSec;
    const ids = new Map<LineTrack, string>();
    const styles = new Map(tracks.map((track) => [track, styleOfTrack(track)]));

    bySample.forEach((lines, sample) => {
        const { index } = road[sample]!;
        const lanes: DetectedLane[] = [];
        const undirected: RoadMarking[] = [];
        for (const { track, line, slot } of lines) {
            const direction = directionOf(slot, index, evidence, memory);
            let id = ids.get(track);
            if (!id) {
                id = `l${ids.size + 1}`;
                ids.set(track, id);
            }
            const points = pointsOf(line, options.width, options.height);
            if (points.length < 2) continue;
            const style = styles.get(track);
            const geometry = {
                id,
                points,
                ...(style ? { style } : {}),
                confidence: Math.round(line.confidence * 100) / 100,
            };
            if (direction) lanes.push({ ...geometry, direction });
            else undirected.push({ ...geometry, kind: UNDIRECTED_LANE });
        }
        if (lanes.length + undirected.length > 0) out.set(index, { lanes, undirected });
    });
    return out;
}

interface Placed {
    track: LineTrack;
    line: LaneLine;
    /** -1 and 1 bound the own lane, -2 and 2 the next ones. */
    slot: number;
}

function assignSlots(lines: Placed[], ref: number, center: number): void {
    const at = (l: Placed) => xAt(l.line, ref);
    const left = lines.filter((l) => at(l) < center).sort((p, q) => at(q) - at(p));
    const right = lines.filter((l) => at(l) >= center).sort((p, q) => at(p) - at(q));
    const width = left[0] && right[0] ? at(right[0]) - at(left[0]) : null;
    if (width !== null && (width < MIN_LANE || width > MAX_LANE)) {
        lines.length = 0;
        return;
    }
    // A lone line far to the side does not bound the own lane.
    if (width === null && [...left, ...right].slice(0, 1).some((l) => Math.abs(at(l) - center) >= 0.35)) {
        lines.length = 0;
        return;
    }
    const gap = (width ?? 0.4) * MIN_NEIGHBOR;
    const kept: Placed[] = [];
    for (const [side, group] of [
        [-1, left],
        [1, right],
    ] as const) {
        let count = 0;
        let inner: Placed | null = null;
        for (const l of group) {
            if (inner && Math.abs(at(l) - at(inner)) < gap) {
                // Of two lines this close, the longer one stays.
                if (l.line.bottom - l.line.top <= inner.line.bottom - inner.line.top) continue;
                kept.pop();
                count -= 1;
            }
            count += 1;
            l.slot = side * count;
            kept.push(l);
            inner = l;
        }
    }
    lines.splice(0, lines.length, ...kept);
}

/**
 * Gives each line one slot for as long as it stays on its side, so that a
 * briefly missing neighbor does not move it inward.
 */
function settleSlots(bySample: readonly Placed[][]): void {
    const votes = new Map<LineTrack, Map<number, number>>();
    for (const lines of bySample) {
        // Only samples with both sides of the own lane count fully.
        const weight = lines.some((l) => l.slot === -1) && lines.some((l) => l.slot === 1) ? 1 : 0.1;
        for (const { track, slot } of lines) {
            const own = votes.get(track) ?? new Map<number, number>();
            own.set(slot, (own.get(slot) ?? 0) + weight);
            votes.set(track, own);
        }
    }
    for (const lines of bySample) {
        for (const placed of lines) {
            const own = [...votes.get(placed.track)!].filter(([slot]) => Math.sign(slot) === Math.sign(placed.slot));
            placed.slot = own.sort((p, q) => q[1] - p[1])[0]![0];
        }
    }
}

/** Column the road runs toward, or the middle of the frame. */
function headingOf(road: readonly RoadSample[], horizon: number): number {
    const xs: number[] = [];
    for (const { scene } of road) {
        for (const line of scene.lines) {
            const slope = (xAt(line, line.bottom) - xAt(line, line.top)) / (line.bottom - line.top);
            xs.push(xAt(line, line.top) + slope * (horizon - line.top));
        }
    }
    return xs.length > 0 ? Math.min(0.6, Math.max(0.4, medianOf(xs))) : 0.5;
}

function link(road: readonly RoadSample[], ref: number): LineTrack[] {
    const tracks: LineTrack[] = [];
    road.forEach(({ index, scene }, sample) => {
        const open = tracks.filter((t) => sample - t.seen[t.seen.length - 1]!.sample <= MAX_MISSED + 1);
        const pairs = open.flatMap((track) =>
            scene.lines.map((line) => ({
                track,
                line,
                gap: Math.abs(xAt(track.seen[track.seen.length - 1]!.line, ref) - xAt(line, ref)),
            })),
        );
        pairs.sort((p, q) => p.gap - q.gap);
        const usedTracks = new Set<LineTrack>();
        const usedLines = new Set<LaneLine>();
        for (const { track, line, gap } of pairs) {
            if (gap > 0.1) break;
            if (usedTracks.has(track) || usedLines.has(line)) continue;
            usedTracks.add(track);
            usedLines.add(line);
            track.seen.push({ sample, index, line });
        }
        for (const line of scene.lines) {
            if (!usedLines.has(line)) tracks.push({ seen: [{ sample, index, line }] });
        }
    });
    return tracks.filter((track) => track.seen.length >= MIN_SIGHTINGS);
}

/** Fills short gaps of a track and evens out its extent and position over neighboring samples. */
function steadied(track: LineTrack, road: readonly RoadSample[], ref: number): LineTrack {
    const filled: LineTrack["seen"] = [];
    track.seen.forEach((next, i) => {
        const prev = track.seen[i - 1];
        if (prev) {
            for (let sample = prev.sample + 1; sample < next.sample; sample += 1) {
                const share = (sample - prev.sample) / (next.sample - prev.sample);
                const line = blend([prev.line, next.line], [1 - share, share], ref);
                filled.push({ sample, index: road[sample]!.index, line });
            }
        }
        filled.push(next);
    });
    const seen = filled.map((entry, i) => {
        const around = filled.slice(Math.max(0, i - 1), i + 2);
        const weights = around.map((other) => (other === entry ? 2 : 1));
        return {
            ...entry,
            line: blend(
                around.map((other) => other.line),
                weights,
                ref,
            ),
        };
    });
    return { seen };
}

function blend(lines: readonly LaneLine[], weights: readonly number[], ref: number): LaneLine {
    const total = weights.reduce((sum, w) => sum + w, 0);
    const mean = (of: (line: LaneLine) => number) =>
        lines.reduce((sum, line, i) => sum + of(line) * weights[i]!, 0) / total;
    const top = mean((line) => line.top);
    const bottom = mean((line) => line.bottom);
    const mid = (top + bottom) / 2;
    // Refit through three shared rows; averaging coefficients of unlike curves drifts.
    const [y0, y1, y2] = [top, mid, Math.max(bottom, Math.min(ref, bottom + 0.05))];
    const [x0, x1, x2] = [y0, y1, y2].map((y) => mean((line) => xAt(line, y))) as [number, number, number];
    const s0 = (x1 - x0) / (y1 - y0);
    const s1 = (x2 - x1) / (y2 - y1);
    const c = (s1 - s0) / (y2 - y0);
    const b = s0 - c * (y0 + y1);
    const a = x0 - b * y0 - c * y0 * y0;
    const lead = lines[weights.indexOf(Math.max(...weights))]!;
    return { a, b, c, top, bottom, confidence: mean((line) => line.confidence), style: lead.style };
}

function styleOfTrack(track: LineTrack): LaneStyle | null {
    let solid = 0;
    let dashed = 0;
    for (const { line } of track.seen) {
        if (line.style === "solid") solid += 1;
        else if (line.style === "dashed") dashed += 1;
    }
    const votes = solid + dashed;
    if (votes < 2) return null;
    if (solid >= votes * 0.7) return "solid";
    if (dashed >= votes * 0.7) return "dashed";
    return null;
}

interface Evidence {
    /** The line on the inner side of the lane the vehicle drove in. */
    slot: number;
    index: number;
    direction: LaneDirection;
}

function observeTraffic(
    road: readonly RoadSample[],
    bySample: readonly { line: LaneLine; slot: number }[][],
    vehicles: readonly MovingVehicle[],
    isMoving: (index: number) => boolean,
    horizon: number,
    center: number,
    stepSec: number,
    facing: CameraFacing,
): Evidence[] {
    const out: Evidence[] = [];
    const sampleAt = new Map(road.map((r, i) => [r.index, i]));
    // Right-hand traffic puts oncoming cars on the left. A rear camera mirrors that.
    const oncomingSide = facing === "front" ? -1 : 1;
    for (const vehicle of vehicles) {
        const motion = motionOf(vehicle, stepSec, facing, isMoving);
        if (!motion) continue;
        const { direction, samples } = motion;
        if (direction === "opposite") {
            // One sighting is one hit. Each later sighting repeats the evidence.
            for (const v of samples) {
                const sample = sampleAt.get(v.index);
                if (sample === undefined || v.bottom < horizon + 0.01) continue;
                if ((v.x - center) * oncomingSide <= 0) continue;
                const slot = neighborSlot(bySample[sample]!, v, horizon, oncomingSide);
                if (slot !== null) out.push({ slot, index: v.index, direction });
            }
            continue;
        }
        const votes = new Map<number, number>();
        for (const v of samples) {
            const sample = sampleAt.get(v.index);
            if (sample === undefined || v.bottom < horizon + 0.01) continue;
            const { scene } = road[sample]!;
            // Parked cars stand beside the drivable area.
            const below = Math.min(0.99, v.bottom + 0.02);
            if (!scene.isDrivable(v.x, below)) continue;
            const slot = laneSlot(bySample[sample]!, v.x, v.bottom);
            if (slot !== null) votes.set(slot, (votes.get(slot) ?? 0) + 1);
        }
        const [slot, count] = [...votes].sort((p, q) => q[1] - p[1])[0] ?? [0, 0];
        const total = [...votes.values()].reduce((s, n) => s + n, 0);
        if (slot === 0 || count < 3 || count < total * 0.7) continue;
        out.push({ slot, index: samples[samples.length >> 1]!.index, direction });
    }
    return out;
}

type VehicleSample = MovingVehicle["samples"][number];
type SlotLine = { line: LaneLine; slot: number };

/** The inner line of the neighboring lane at (x, y); 0 for the own lane. */
function laneSlot(lines: readonly SlotLine[], x: number, y: number): number | null {
    const left = lines.find((l) => l.slot === -1);
    const right = lines.find((l) => l.slot === 1);
    if (!left || !right) return null;
    const width = xAt(right.line, y) - xAt(left.line, y);
    if (width <= 0) return null;
    const side = x < xAt(left.line, y) ? -1 : x > xAt(right.line, y) ? 1 : 0;
    if (side === 0) return 0;
    const outer = outward(lines, side);
    for (let i = outer.length - 1; i >= 0; i -= 1) {
        const offset = (x - xAt(outer[i]!.line, y)) * side;
        if (offset <= 0) continue;
        const next = outer[i + 1];
        const room = next ? (xAt(next.line, y) - xAt(outer[i]!.line, y)) * side : width * 1.2;
        return offset < room ? outer[i]!.slot : null;
    }
    return null;
}

function outward(lines: readonly SlotLine[], side: number): SlotLine[] {
    return lines.filter((l) => Math.sign(l.slot) === side).sort((p, q) => Math.abs(p.slot) - Math.abs(q.slot));
}

/**
 * The inner line of the neighboring lane on `side`. The outer line may be
 * missing. A vehicle farther out than a lane and a half sits past a median
 * or tracks and does not color the neighbor.
 */
function neighborSlot(lines: readonly SlotLine[], v: VehicleSample, horizon: number, side: number): number | null {
    const y = Math.max(v.bottom, horizon + 0.02);
    const at = (l: SlotLine) => {
        const { top, bottom } = l.line;
        if (y >= top) return xAt(l.line, Math.min(y, bottom + 0.05));
        const mid = (top + bottom) / 2;
        return xAt(l.line, top) + ((xAt(l.line, mid) - xAt(l.line, top)) / (mid - top)) * (y - top);
    };
    const outer = outward(lines, side);
    const inner = outer[0];
    if (!inner) return null;
    const from = at(inner);
    const offset = (v.x - from) * side;
    if (offset <= 0) return null;
    const next = outer[1];
    const left = lines.find((l) => l.slot === -1);
    const right = lines.find((l) => l.slot === 1);
    const lane = left && right ? Math.abs(at(right) - at(left)) : 0.25;
    const room = next ? (at(next) - from) * side : lane * MAX_NEIGHBOR_WIDTHS;
    if (room <= 0 || offset >= room) return null;
    if (next && (room < v.w * 0.8 || room > v.w * 5)) return null;
    return inner.slot;
}

interface Motion {
    direction: LaneDirection;
    /** The stretch that shows it. */
    samples: VehicleSample[];
}

/**
 * Oncoming traffic closes in faster than overtaken or parked vehicles
 * usually do. A vehicle that holds its distance for seconds while the own
 * car moves goes the same way.
 */
export function motionOf(
    vehicle: MovingVehicle,
    stepSec: number,
    facing: CameraFacing,
    isMoving: (index: number) => boolean,
): Motion | null {
    const inner = vehicle.samples.filter((s) => s.x - s.w / 2 > 0.01 && s.x + s.w / 2 < 0.99);
    if (inner.length < 2) return null;
    const approach = vehicle.view
        ? facingApproach(vehicle, inner, stepSec, facing)
        : approachOf(inner, vehicle.scale ?? 1, stepSec, facing);
    if (approach) return { direction: "opposite", samples: approach };
    if (inner.length < 3) return null;
    const seconds = (inner[inner.length - 1]!.index - inner[0]!.index) * stepSec;
    if (seconds < MIN_FOLLOW_SEC || Math.max(...inner.map((s) => s.w)) < 0.03) return null;
    const times = inner.map((s) => s.index * stepSec);
    const sizes = inner.map((s) => Math.log(Math.sqrt(s.w * s.h)));
    const rate = slopeOf(times, sizes);
    if (Math.abs(rate) > FOLLOWING_RATE) return null;
    // A row of parked cars can pass for one vehicle that keeps jumping in size.
    const mean = sizes.reduce((s, v) => s + v, 0) / sizes.length;
    const mid = times.reduce((s, v) => s + v, 0) / times.length;
    const scatter = sizes.reduce((s, v, i) => s + Math.abs(v - mean - rate * (times[i]! - mid)), 0) / sizes.length;
    if (scatter > MAX_FOLLOW_SCATTER) return null;
    if (medianOf(inner.map((s) => s.h / s.w)) < MIN_END_VIEW) return null;
    const moving = inner.filter((s) => isMoving(s.index)).length;
    return moving >= inner.length * 0.8 ? { direction: "same", samples: inner } : null;
}

/**
 * Oncoming when the facing end is clear, the camera moves, and the vehicle
 * closes at least slowly. Without a view the old speed gate stays, for
 * callers that only have the stored boxes.
 */
function facingApproach(
    vehicle: MovingVehicle,
    samples: readonly VehicleSample[],
    stepSec: number,
    facing: CameraFacing,
): VehicleSample[] | null {
    if (!showsFacingEnd(vehicle.view, facing)) return null;
    if (medianOf(samples.map((s) => s.h / s.w)) < MIN_END_VIEW) return null;
    const path = facing === "front" ? [...samples] : [...samples].reverse();
    const meters = path.map(
        (s) => (FOCAL_PER_WIDTH * (vehicle.scale ?? 1) * Math.sqrt(CAR_WIDTH_M * CAR_HEIGHT_M)) / Math.sqrt(s.w * s.h),
    );
    const time = (i: number) => Math.abs(path[i]!.index - path[0]!.index) * stepSec;
    let end = 0;
    for (let i = 1; i < path.length; i += 1) if (meters[i]! < meters[end]!) end = i;
    if (end === 0) return null;
    const seconds = time(end) - time(0);
    if (seconds <= 0) return null;
    const speed = (meters[0]! - meters[end]!) / seconds;
    const growth = Math.log(meters[0]! / meters[end]!);
    if (speed < SUPPORT_MPS && growth < 0.2) return null;
    return path.slice(0, end + 1);
}

/** The unbroken stretch of fast closing that ends where the vehicle is nearest. */
function approachOf(
    samples: readonly VehicleSample[],
    scale: number,
    stepSec: number,
    facing: CameraFacing,
): VehicleSample[] | null {
    // Behind the car, oncoming traffic moves away.
    const path = facing === "front" ? [...samples] : [...samples].reverse();
    const meters = path.map(
        (s) => (FOCAL_PER_WIDTH * scale * Math.sqrt(CAR_WIDTH_M * CAR_HEIGHT_M)) / Math.sqrt(s.w * s.h),
    );
    const time = (i: number) => Math.abs(path[i]!.index - path[0]!.index) * stepSec;
    let end = 0;
    for (let i = 1; i < path.length; i += 1) if (meters[i]! < meters[end]!) end = i;
    if (meters[end]! > MAX_NEAREST_M || time(path.length - 1) - time(end) > 0.5) return null;
    let start = end;
    while (start > 0 && time(end) - time(start - 1) <= MAX_APPROACH_SEC && meters[start - 1]! > meters[start]! * 1.05) {
        start -= 1;
    }
    if (start === end || time(start) > 3) return null;
    const seconds = time(end) - time(start);
    const growth = Math.log(meters[start]! / meters[end]!);
    const stretch = path.slice(start, end + 1);
    const speed = -slopeOf(
        stretch.map((_, i) => time(start + i)),
        meters.slice(start, end + 1),
    );
    const isPair = stretch.length === 2;
    if (speed < (isPair ? ONCOMING_PAIR_MPS : ONCOMING_MPS)) return null;
    if (growth < (isPair ? 0.45 : 0.7) || growth / seconds < 0.5) return null;
    if (medianOf(stretch.map((s) => s.h / s.w)) < MIN_END_VIEW) return null;
    return stretch;
}

/** Least-squares slope. */
export function slopeOf(xs: readonly number[], ys: readonly number[]): number {
    const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
    const my = ys.reduce((s, y) => s + y, 0) / ys.length;
    let num = 0;
    let den = 0;
    xs.forEach((x, i) => {
        num += (x - mx) * (ys[i]! - my);
        den += (x - mx) ** 2;
    });
    return den > 0 ? num / den : 0;
}

function directionOf(slot: number, index: number, evidence: readonly Evidence[], memory: number): LaneDirection | null {
    if (Math.abs(slot) === 1) return "same";
    const inner = slot - Math.sign(slot);
    let same = 0;
    let opposite = 0;
    for (const e of evidence) {
        if (e.slot !== inner || Math.abs(e.index - index) > memory) continue;
        if (e.direction === "same") same += 1;
        else opposite += 1;
    }
    if (opposite >= MIN_OPPOSITE_EVIDENCE && same === 0) return "opposite";
    if (same > 0 && opposite === 0) return "same";
    return null;
}

/** Evenly spaced points from near to far, inside the frame. */
function pointsOf(line: LaneLine, width: number, height: number): AnalysisPoint[] {
    let bottom = line.bottom;
    while (bottom > line.top && (xAt(line, bottom) < 0 || xAt(line, bottom) > 1)) bottom -= 0.005;
    if (bottom - line.top < 0.04) return [];
    return Array.from({ length: POINTS }, (_, i): AnalysisPoint => {
        const y = bottom + ((line.top - bottom) * i) / (POINTS - 1);
        const x = Math.min(1, Math.max(0, xAt(line, y)));
        return [Math.round(x * width), Math.round(y * height)];
    });
}
