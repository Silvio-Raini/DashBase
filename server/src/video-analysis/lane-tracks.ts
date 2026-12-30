// Follows lane lines over time and assigns each the direction of its traffic.

import { medianOf } from "../following-distance/plate-scale.js";
import type { CameraFacing } from "./analyzer.js";
import { type LaneLine, type RoadScene, xAt } from "./lanes.js";
import type { AnalysisPoint, DetectedLane, LaneDirection, LaneStyle, RoadMarking } from "./types.js";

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

/** A vehicle followed over time, in shares of the frame. */
export interface MovingVehicle {
    samples: { index: number; x: number; bottom: number; w: number; h: number }[];
}

interface LineTrack {
    seen: { sample: number; index: number; line: LaneLine }[];
}

const POINTS = 8;
const MAX_MISSED = 2;
const MIN_SIGHTINGS = 3;
/** Seconds around a moment in which observed traffic tells the direction of a lane. */
const MEMORY_SEC = 20;
/** Fastest approach, in 1/s (relative speed over distance), of traffic going the same way. */
const ONCOMING_RATE = 0.9;
const FOLLOWING_RATE = 0.2;
const MIN_FOLLOW_SEC = 3;
/** Widest plausible own lane, in shares of the frame width at the reference row. */
const MIN_LANE = 0.15;
const MAX_LANE = 0.9;

/**
 * The lines on both sides of the own lane belong to the own direction. No
 * model tells the direction of the other lanes, so it comes from vehicles
 * seen driving in them. Lines without such evidence stay apart as undirected.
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
    const bySample = road.map(() => [] as { track: LineTrack; line: LaneLine; slot: number }[]);
    for (const track of tracks) {
        for (const { sample, line } of track.seen) bySample[sample]!.push({ track, line, slot: 0 });
    }
    for (const lines of bySample) {
        const left = lines.filter((l) => xAt(l.line, ref) < center).sort((p, q) => xAt(q.line, ref) - xAt(p.line, ref));
        const right = lines.filter((l) => xAt(l.line, ref) >= center).sort((p, q) => xAt(p.line, ref) - xAt(q.line, ref));
        const width = left[0] && right[0] ? xAt(right[0].line, ref) - xAt(left[0].line, ref) : null;
        if (width !== null && (width < MIN_LANE || width > MAX_LANE)) {
            lines.length = 0;
            continue;
        }
        // A lone line far to the side does not bound the own lane.
        const isNear = (l: { line: LaneLine }) => width !== null || Math.abs(xAt(l.line, ref) - center) < 0.35;
        if (![...left.slice(0, 1), ...right.slice(0, 1)].every(isNear)) {
            lines.length = 0;
            continue;
        }
        left.forEach((l, i) => {
            l.slot = -(i + 1);
        });
        right.forEach((l, i) => {
            l.slot = i + 1;
        });
    }

    const evidence = observeTraffic(road, bySample, vehicles, isMoving, horizon, options.stepSec, options.facing);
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
        return { ...entry, line: blend(around.map((other) => other.line), weights, ref) };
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
    stepSec: number,
    facing: CameraFacing,
): Evidence[] {
    const out: Evidence[] = [];
    const sampleAt = new Map(road.map((r, i) => [r.index, i]));
    for (const { samples } of vehicles) {
        const direction = motionOf(samples, stepSec, facing, isMoving);
        if (!direction) continue;
        const votes = new Map<number, number>();
        for (const v of samples) {
            const sample = sampleAt.get(v.index);
            if (sample === undefined || v.bottom < horizon + 0.03) continue;
            const { scene } = road[sample]!;
            // Parked cars stand beside the drivable area.
            const below = Math.min(0.99, v.bottom + 0.02);
            if (!scene.isDrivable(v.x, below) && !scene.isDrivable(v.x - v.w / 3, below)) continue;
            const lines = bySample[sample]!;
            const slot = laneSlot(lines, v.x, v.bottom);
            if (slot !== null) votes.set(slot, (votes.get(slot) ?? 0) + 1);
        }
        const [slot, count] = [...votes].sort((p, q) => q[1] - p[1])[0] ?? [0, 0];
        const total = [...votes.values()].reduce((s, n) => s + n, 0);
        if (slot === 0 || count < 2 || count < total * 0.7) continue;
        out.push({ slot, index: samples[samples.length >> 1]!.index, direction });
    }
    return out;
}

/** The inner line of the neighboring lane at (x, y); 0 for the own lane. */
function laneSlot(lines: readonly { line: LaneLine; slot: number }[], x: number, y: number): number | null {
    const left = lines.find((l) => l.slot === -1);
    const right = lines.find((l) => l.slot === 1);
    if (!left || !right) return null;
    const width = xAt(right.line, y) - xAt(left.line, y);
    if (width <= 0) return null;
    const side = x < xAt(left.line, y) ? -1 : x > xAt(right.line, y) ? 1 : 0;
    if (side === 0) return 0;
    const outer = lines.filter((l) => Math.sign(l.slot) === side).sort((p, q) => Math.abs(p.slot) - Math.abs(q.slot));
    for (let i = outer.length - 1; i >= 0; i -= 1) {
        const offset = (x - xAt(outer[i]!.line, y)) * side;
        if (offset <= 0) continue;
        const next = outer[i + 1];
        const room = next ? (xAt(next.line, y) - xAt(outer[i]!.line, y)) * side : width * 1.2;
        return offset < room ? outer[i]!.slot : null;
    }
    return null;
}

/**
 * Oncoming traffic closes in far faster than any vehicle going the same way.
 * A vehicle that holds its distance for seconds while the own car moves goes
 * the same way.
 */
export function motionOf(
    samples: MovingVehicle["samples"],
    stepSec: number,
    facing: CameraFacing,
    isMoving: (index: number) => boolean,
): LaneDirection | null {
    const inner = samples.filter((s) => s.x - s.w / 2 > 0.01 && s.x + s.w / 2 < 0.99);
    if (inner.length < 3) return null;
    const first = inner[0]!;
    const last = inner[inner.length - 1]!;
    const seconds = (last.index - first.index) * stepSec;
    const size = (s: { w: number; h: number }) => Math.log(Math.sqrt(s.w * s.h));
    // Least-squares slope of the log size: relative speed divided by distance.
    const n = inner.length;
    const mt = inner.reduce((s, v) => s + v.index * stepSec, 0) / n;
    const ms = inner.reduce((s, v) => s + size(v), 0) / n;
    let num = 0;
    let den = 0;
    for (const v of inner) {
        num += (v.index * stepSec - mt) * (size(v) - ms);
        den += (v.index * stepSec - mt) ** 2;
    }
    const rate = num / den;
    // Behind the car, oncoming traffic moves away.
    const closing = facing === "front" ? rate : -rate;
    const growth = Math.abs(size(last) - size(first));
    const nearest = Math.max(...inner.map((s) => s.w));
    if (closing >= ONCOMING_RATE && growth >= 0.7 && nearest >= 0.06) return "opposite";
    if (seconds >= MIN_FOLLOW_SEC && Math.abs(rate) <= FOLLOWING_RATE && nearest >= 0.03) {
        const moving = inner.filter((s) => isMoving(s.index)).length;
        if (moving >= n * 0.8) return "same";
    }
    return null;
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
    if (opposite > 0 && same === 0) return "opposite";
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
