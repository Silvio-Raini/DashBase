import { iouOf } from "../plates/geometry.js";

/** Estimated distance to the vehicle ahead at `t` seconds of the original file. */
export interface DistanceSample {
    t: number;
    meters: number;
}

/** An unbroken stretch of reliable estimates. Outside every segment the distance is unknown. */
export type DistanceSegment = DistanceSample[];

export type VehicleKind = "car" | "motorcycle" | "bus" | "truck";

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** A detected vehicle in pixels of the frame. */
export interface VehicleBox extends Rect {
    kind: VehicleKind;
    score: number;
}

export interface VehicleFrame {
    t: number;
    boxes: readonly VehicleBox[];
}

/** The frame and the part of it the detector looked at. */
export interface VehicleView {
    width: number;
    height: number;
    region: Rect;
}

/**
 * Focal length at the image center as a share of the frame width, typical of
 * wide-angle dashcams. Recordings carry no calibration, so every estimate
 * shares the error of this assumption.
 */
export const FOCAL_PER_WIDTH = 0.5;
/** Typical distance from a windscreen camera to the front bumper. */
export const CAMERA_TO_BUMPER_M = 1.5;
export const CAR_WIDTH_M = 1.8;
export const HEAVY_WIDTH_M = 2.5;
const MOTORCYCLE_WIDTH_M = 0.8;

/** The assumed focal length holds for the usual 16:9 frame only. */
const MIN_FRAME_ASPECT = 1.7;
const MAX_FRAME_ASPECT = 1.85;

/** Height to width of a vehicle seen from straight behind. Wider boxes show its side. */
const MIN_CAR_SHAPE = 0.58;
/** The detector calls many SUVs and pickups trucks; only tall ones are heavy vehicles. */
const MAX_CAR_SHAPE = 0.98;
const MAX_HEAVY_SHAPE = 1.7;
/** Flatter boxes, and boxes across the whole view, are the bonnet or the dashboard. */
const MIN_SHAPE = 0.5;
const MAX_REGION_SHARE = 0.85;

const MIN_TRACK_SCORE = 0.45;
/** A faint vehicle seen only briefly is taken for noise and does not block the view. */
const MIN_FAINT_SIGHTINGS = 3;
/** Half width of the window that smooths detector noise. */
const SMOOTH_SEC = 1.5;
const MIN_WINDOW = 4;
/** Narrower vehicles change their measured width too much for a pixel or two. */
const MIN_WIDTH_SHARE = 0.022;
/** Largest mean deviation of single measurements from the smoothed course. */
const MAX_JITTER = 0.08;
/** Half width of the corridor ahead, measured to the vehicle's center. */
const CORRIDOR_M = 1.4;
const MIN_DISTANCE_M = 1;
const MAX_DISTANCE_M = 40;
/** Faster changes are oncoming traffic or a broken track. */
const MAX_CLOSING_MPS = 20;
/** Faster sideways motion is crossing traffic or a lane change. */
const MAX_SIDEWAYS_MPS = 1.5;
const MIN_SEGMENT_SEC = 1.5;
/** A second vehicle this close behind the lead one makes the choice unclear. */
const AMBIGUOUS_RATIO = 1.25;
/** Share of a vehicle's box another, nearer one may cover. */
const MAX_COVERED = 0.15;
/** Share of the frame height below which the wheels of a vehicle ahead appear. */
const MIN_ROW = 0.3;
const EDGE_SHARE = 0.01;
/** Frames a track survives without a detection. */
const MAX_MISSED = 1;

interface Sighting {
    index: number;
    t: number;
    box: VehicleBox;
}

interface Point extends Sighting {
    track: number;
    /** Distance from the camera, for choosing the nearest vehicle. */
    rangeM: number;
    offsetM: number;
    isReliable: boolean;
}

export function isMeasurableFrame(width: number, height: number): boolean {
    const aspect = width / height;
    return aspect >= MIN_FRAME_ASPECT && aspect <= MAX_FRAME_ASPECT;
}

/**
 * Estimates the following distance over time from the apparent width of the
 * nearest vehicle in the corridor ahead. `frames` come evenly spaced and in
 * order. Stretches without a reliable estimate are left out.
 */
export function estimateFollowingDistance(frames: readonly VehicleFrame[], view: VehicleView): DistanceSegment[] {
    if (!isMeasurableFrame(view.width, view.height)) return [];
    const byFrame: Point[][] = frames.map(() => []);
    trackVehicles(frames, view).forEach((track, id) => {
        for (const point of measureTrack(track, id, view)) byFrame[point.index]!.push(point);
    });
    return segmentsOf(byFrame);
}

function isVehicle(box: VehicleBox, region: Rect): boolean {
    if (![box.x, box.y, box.w, box.h, box.score].every(Number.isFinite) || box.w <= 0 || box.h <= 0) return false;
    return box.h / box.w >= MIN_SHAPE && box.w <= region.w * MAX_REGION_SHARE;
}

function trackVehicles(frames: readonly VehicleFrame[], view: VehicleView): Sighting[][] {
    const tracks: Sighting[][] = [];
    let open: Sighting[][] = [];
    frames.forEach((frame, index) => {
        open = open.filter((track) => index - track[track.length - 1]!.index <= MAX_MISSED + 1);
        const boxes = frame.boxes.filter((box) => isVehicle(box, view.region));
        const pairs: { track: Sighting[]; box: VehicleBox; cost: number }[] = [];
        for (const track of open) {
            for (const box of boxes) {
                const cost = matchCost(track[track.length - 1]!.box, box);
                if (cost !== null) pairs.push({ track, box, cost });
            }
        }
        pairs.sort((a, b) => a.cost - b.cost);
        const taken = new Set<VehicleBox | Sighting[]>();
        for (const { track, box } of pairs) {
            if (taken.has(track) || taken.has(box)) continue;
            taken.add(track).add(box);
            track.push({ index, t: frame.t, box });
        }
        for (const box of boxes) {
            if (taken.has(box)) continue;
            const track = [{ index, t: frame.t, box }];
            tracks.push(track);
            open.push(track);
        }
    });
    return tracks;
}

/** Small vehicles move by more than their own width between samples, so overlap alone is not enough. */
function matchCost(a: Rect, b: Rect): number | null {
    const growth = Math.abs(Math.log(b.w / a.w));
    const shift = Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h - b.y - b.h) / Math.max(a.w, b.w);
    if (growth > 0.4 || shift > 1) return null;
    return shift + growth - iouOf(a, b);
}

interface VehicleSize {
    widthM: number;
    isKnown: boolean;
}

/** One size for the whole track, so a flickering class does not move the estimate. */
function sizeOf(track: readonly Sighting[]): VehicleSize {
    const votes: Record<VehicleKind, number> = { car: 0, motorcycle: 0, bus: 0, truck: 0 };
    for (const { box } of track) votes[box.kind] += box.score;
    const kind = (Object.keys(votes) as VehicleKind[]).reduce((a, b) => (votes[b] > votes[a] ? b : a));
    const shape = median(track.map(({ box }) => box.h / box.w));
    if (kind === "motorcycle") return { widthM: MOTORCYCLE_WIDTH_M, isKnown: false };
    if (kind !== "car" && shape > MAX_CAR_SHAPE) return { widthM: HEAVY_WIDTH_M, isKnown: shape <= MAX_HEAVY_SHAPE };
    return { widthM: CAR_WIDTH_M, isKnown: kind !== "bus" && shape >= MIN_CAR_SHAPE && shape <= MAX_CAR_SHAPE };
}

function measureTrack(track: readonly Sighting[], id: number, view: VehicleView): Point[] {
    const size = sizeOf(track);
    const isFaint = median(track.map(({ box }) => box.score)) < MIN_TRACK_SCORE;
    if (isFaint && track.length < MIN_FAINT_SIGHTINGS) return [];
    const isSure = size.isKnown && !isFaint;
    const focalPx = FOCAL_PER_WIDTH * view.width;
    const times = track.map((sighting) => sighting.t);
    const ranges = track.map(({ box }) => (focalPx * size.widthM) / box.w);
    // The offset in meters does not depend on the focal length.
    const offsets = track.map(({ box }) => ((box.x + box.w / 2 - view.width / 2) / box.w) * size.widthM);
    const edge = view.region.w * EDGE_SHARE;
    const first = times[0]!;
    const last = times[times.length - 1]!;
    // At a lower sampling rate the window still holds enough samples.
    const reach = Math.max(SMOOTH_SEC, track.length > 1 ? (2 * (last - first)) / (track.length - 1) : 0);
    return track.map((sighting, i) => {
        const { t, box } = sighting;
        // The window keeps its length at both ends of a track.
        const start = Math.max(first, Math.min(t - reach, last - 2 * reach));
        let from = i;
        let to = i;
        while (from > 0 && times[from - 1]! >= start - 1e-6) from -= 1;
        while (to < times.length - 1 && times[to + 1]! <= start + 2 * reach + 1e-6) to += 1;
        const span = times.slice(from, to + 1);
        const range = fitLine(span, ranges.slice(from, to + 1));
        const offset = fitLine(span, offsets.slice(from, to + 1));
        const rangeM = range.at(t);
        const meters = rangeM - CAMERA_TO_BUMPER_M;
        const isCut = box.x <= view.region.x + edge || box.x + box.w >= view.region.x + view.region.w - edge;
        const isReliable =
            isSure &&
            !isCut &&
            span.length >= MIN_WINDOW &&
            rangeM > 0 &&
            (size.widthM * focalPx) / rangeM >= MIN_WIDTH_SHARE * view.width &&
            range.spread <= MAX_JITTER &&
            Math.abs(range.slope) <= MAX_CLOSING_MPS &&
            Math.abs(offset.slope) <= MAX_SIDEWAYS_MPS &&
            (box.y + box.h) / view.height >= MIN_ROW &&
            meters >= MIN_DISTANCE_M &&
            meters <= MAX_DISTANCE_M;
        return { ...sighting, track: id, rangeM: rangeM > 0 ? rangeM : ranges[i]!, offsetM: offset.at(t), isReliable };
    });
}

interface Line {
    at(t: number): number;
    /** Change per second. */
    slope: number;
    /** Mean relative deviation from the line, leaving out the worst value. */
    spread: number;
}

/** Theil–Sen line through a window, so a single bad box does not tilt it. */
function fitLine(times: readonly number[], values: readonly number[]): Line {
    const slopes: number[] = [];
    for (let i = 0; i < values.length; i += 1) {
        for (let j = i + 1; j < values.length; j += 1) {
            const dt = times[j]! - times[i]!;
            if (dt > 0) slopes.push((values[j]! - values[i]!) / dt);
        }
    }
    const slope = slopes.length > 0 ? median(slopes) : 0;
    const origin = times[0]!;
    const base = median(values.map((value, i) => value - slope * (times[i]! - origin)));
    const at = (t: number) => base + slope * (t - origin);
    const deviations = values.map((value, i) => Math.abs(value - at(times[i]!)) / Math.max(1e-6, at(times[i]!)));
    const total = deviations.reduce((sum, value) => sum + value, 0) - Math.max(...deviations);
    const spread = deviations.length > 1 ? total / (deviations.length - 1) : 0;
    return { at, slope, spread };
}

function segmentsOf(byFrame: readonly Point[][]): DistanceSegment[] {
    const segments: DistanceSegment[] = [];
    const lastIndex = new Map<number, number>();
    for (const points of byFrame) for (const point of points) lastIndex.set(point.track, point.index);
    let current: DistanceSegment = [];
    let previous: number | null = null;
    const close = () => {
        const first = current[0];
        const last = current[current.length - 1];
        if (first && last && last.t - first.t >= MIN_SEGMENT_SEC - 1e-6) segments.push(current);
        current = [];
        previous = null;
    };
    for (const [index, points] of byFrame.entries()) {
        // Bridge a frame in which the detector missed the lead vehicle.
        const held: number | null = previous;
        if (held !== null && lastIndex.get(held)! > index && !points.some((point) => point.track === held)) continue;
        const lead = leadOf(points);
        if (!lead || lead.track !== held) close();
        if (!lead) continue;
        previous = lead.track;
        current.push({ t: lead.t, meters: Math.round((lead.rangeM - CAMERA_TO_BUMPER_M) * 10) / 10 });
    }
    close();
    return segments;
}

/** The nearest vehicle ahead, or null when there is none or its distance cannot be trusted. */
function leadOf(points: readonly Point[]): Point | null {
    const ahead = points.filter((point) => Math.abs(point.offsetM) <= CORRIDOR_M).sort((a, b) => a.rangeM - b.rangeM);
    const lead = ahead[0];
    if (!lead?.isReliable) return null;
    const rival = ahead[1];
    if (rival && rival.rangeM < lead.rangeM * AMBIGUOUS_RATIO) return null;
    const isCovered = points.some(
        (point) =>
            point !== lead &&
            point.box.y + point.box.h > lead.box.y + lead.box.h &&
            coveredShare(lead.box, point.box) > MAX_COVERED,
    );
    return isCovered ? null : lead;
}

function coveredShare(box: Rect, other: Rect): number {
    const w = Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x);
    const h = Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y);
    return w > 0 && h > 0 ? (w * h) / (box.w * box.h) : 0;
}

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
