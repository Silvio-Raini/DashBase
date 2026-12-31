import { iouOf } from "../plates/geometry.js";
import {
    CAR_WIDTH_M,
    type DistanceFacing,
    type DistanceProfile,
    distanceProfile,
    HEAVY_WIDTH_M,
    MOTORCYCLE_WIDTH_M,
} from "./calibration.js";
import { medianOf as median, type PlatePath, PlateScale } from "./plate-scale.js";

/** Estimated distance to the vehicle ahead at `t` seconds of the original file. */
export interface DistanceSample {
    t: number;
    meters: number;
    /** Middle of the lower edge of that vehicle, in shares of the frame. */
    x: number;
    y: number;
}

/** An unbroken stretch of reliable estimates. Outside every segment the distance is unknown. */
export type DistanceSegment = DistanceSample[];

/** `[t, x, y, w, h]`: seconds of the original file and a box in shares of the frame. */
export type VehicleSample = [t: number, x: number, y: number, w: number, h: number];

/**
 * Path of one recognized vehicle, stored as JSON in `following_distances.vehicles`.
 * Further facts about the vehicle belong in new fields here and in `readVehicles`.
 */
export interface VehicleTrack {
    /** The detector's class over the whole path. It often calls SUVs and pickups trucks. */
    kind: VehicleKind;
    samples: VehicleSample[];
}

export interface VehicleAnalysis {
    segments: DistanceSegment[];
    vehicles: VehicleTrack[];
    /** Camera the estimate was made for. Older stored rows count as front. */
    facing?: DistanceFacing;
}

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

/** The assumed focal length holds for the usual 16:9 frame only. */
const MIN_FRAME_ASPECT = 1.7;
const MAX_FRAME_ASPECT = 1.85;

/** The detector calls many SUVs and pickups trucks; only tall ones are heavy vehicles. */
const MAX_CAR_SHAPE = 0.98;
const MAX_HEAVY_SHAPE = 1.7;
/** Flatter boxes, and boxes across the whole measured part, are the bonnet or the dashboard. */
const MIN_SHAPE = 0.5;
/** Outlines also take in vehicles seen from the side; only flatter or wider boxes pass for the bonnet. */
const MIN_OUTLINE_SHAPE = 0.3;
const MAX_OUTLINE_SHARE = 0.7;
/** A close rear vehicle may fill most of the frame; only a box across the picture is the own body. */
const MAX_REAR_OUTLINE_SHARE = 0.95;

/** Share of the plate-derived width in the width of a vehicle with a known class. */
const PLATE_WEIGHT = 0.5;
/**
 * Plate-derived widths that fit each class. Outside them the plate is taken
 * for a shortened one or a wrong match. The car range reaches up to vans.
 */
const CAR_RANGE_M = [1.55, 2.2] as const;
const HEAVY_RANGE_M = [1.9, 2.8] as const;
/** Widths accepted when only the plate tells the size. */
const ANY_RANGE_M = [1.55, 2.8] as const;

const MIN_TRACK_SCORE = 0.45;
/** A vehicle seen once is outlined only with this score: traffic passing at the side is often caught once. */
const MIN_OUTLINED_SIGHTINGS = 2;
const MIN_SINGLE_SCORE = 0.55;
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
 * order. Stretches without a reliable estimate are left out. `plates` refine
 * the assumed width of the vehicles that carry them.
 */
export function estimateFollowingDistance(
    frames: readonly VehicleFrame[],
    view: VehicleView,
    plates: readonly PlatePath[] = [],
    facing: DistanceFacing = "front",
): DistanceSegment[] {
    return analyzeVehicles(frames, view, plates, facing).segments;
}

/** The following distance together with the paths of all recognized vehicles. */
export function analyzeVehicles(
    frames: readonly VehicleFrame[],
    view: VehicleView,
    plates: readonly PlatePath[] = [],
    facing: DistanceFacing = "front",
): VehicleAnalysis {
    if (!isMeasurableFrame(view.width, view.height)) return { segments: [], vehicles: [], facing };
    const profile = distanceProfile(facing);
    return {
        segments: measureFrames(frames, view, plates, profile),
        vehicles: outlineFrames(frames, view, profile),
        facing,
    };
}

function measureFrames(
    frames: readonly VehicleFrame[],
    view: VehicleView,
    plates: readonly PlatePath[],
    profile: DistanceProfile,
): DistanceSegment[] {
    const measured = measuredView(view, profile);
    const tracks = trackVehicles(frames, (box) => measuredBox(box, measured.region, profile), matchCost);
    const boxesAt: Rect[][] = frames.map(() => []);
    for (const track of tracks) for (const { index, box } of track) boxesAt[index]!.push(box);
    const byFrame: Point[][] = frames.map(() => []);
    tracks.forEach((track, id) => {
        const isFaint = median(track.map(({ box }) => box.score)) < MIN_TRACK_SCORE;
        if (isFaint && track.length < MIN_FAINT_SIGHTINGS) return;
        const scale = new PlateScale();
        if (plates.length > 0 && !isFaint) {
            for (const { index, t, box } of track) scale.add(plates, t, box, boxesAt[index]!);
        }
        const size = fusedSize(sizeOf(track, profile), scale.widthM());
        for (const point of measureTrack(track, id, measured, size, isFaint, profile))
            byFrame[point.index]!.push(point);
    });
    return segmentsOf(byFrame, view, profile);
}

function outlineFrames(frames: readonly VehicleFrame[], view: VehicleView, profile: DistanceProfile): VehicleTrack[] {
    const headingX = view.width * profile.headingShare;
    const tracks = trackVehicles(
        frames,
        (box) => (isOutlinable(box, view, profile) ? box : null),
        (a, b) =>
            matchCost(a, b) ??
            passingCost(a, b, headingX) ??
            (profile.allowReceding ? recedingCost(a, b, headingX) : null),
    );
    return tracks
        .filter((track) => {
            const score = median(track.map(({ box }) => box.score));
            return track.length >= MIN_OUTLINED_SIGHTINGS ? score >= MIN_TRACK_SCORE : score >= MIN_SINGLE_SCORE;
        })
        .map((track) => outlineOf(track, view));
}

/** Whether a box lies inside the part of the frame in which vehicles are measured. */
export function isInMeasuredPart(box: Rect, view: VehicleView, facing: DistanceFacing = "front"): boolean {
    const { region } = measuredView(view, distanceProfile(facing));
    return box.x > region.x && box.x + box.w < region.x + region.w;
}

/** Narrows the scanned region to the part around the heading. */
function measuredView(view: VehicleView, profile: DistanceProfile): VehicleView {
    const { region } = view;
    const half = (view.width * profile.measuredShare) / 2;
    const left = Math.max(region.x, view.width * profile.headingShare - half);
    const right = Math.min(region.x + region.w, view.width * profile.headingShare + half);
    return { ...view, region: { ...region, x: left, w: right - left } };
}

/** The part of a box inside the measured region, so vehicles at the sides never affect the estimate. */
function measuredBox(box: VehicleBox, region: Rect, profile: DistanceProfile): VehicleBox | null {
    if (!isValid(box)) return null;
    const left = Math.max(box.x, region.x);
    const right = Math.min(box.x + box.w, region.x + region.w);
    if (right <= left) return null;
    const inside = { ...box, x: left, w: right - left };
    return isVehicle(inside, region, profile) ? inside : null;
}

function isOutlinable(box: VehicleBox, view: VehicleView, profile: DistanceProfile): boolean {
    const maxShare = profile.facing === "rear" ? MAX_REAR_OUTLINE_SHARE : MAX_OUTLINE_SHARE;
    return isValid(box) && box.h / box.w >= MIN_OUTLINE_SHAPE && box.w <= view.width * maxShare;
}

function share(value: number, whole: number): number {
    return Math.round((value / whole) * 10_000) / 10_000;
}

function outlineOf(track: readonly Sighting[], view: VehicleView): VehicleTrack {
    return {
        kind: kindOf(track),
        samples: track.map(({ t, box }) => [
            Math.round(t * 100) / 100,
            share(box.x, view.width),
            share(box.y, view.height),
            share(box.w, view.width),
            share(box.h, view.height),
        ]),
    };
}

function isValid(box: VehicleBox): boolean {
    return [box.x, box.y, box.w, box.h, box.score].every(Number.isFinite) && box.w > 0 && box.h > 0;
}

function isVehicle(box: VehicleBox, region: Rect, profile: DistanceProfile): boolean {
    return box.h / box.w >= MIN_SHAPE && box.w <= region.w * profile.maxRegionShare;
}

function trackVehicles(
    frames: readonly VehicleFrame[],
    accept: (box: VehicleBox) => VehicleBox | null,
    costOf: (a: Rect, b: Rect) => number | null,
): Sighting[][] {
    const tracks: Sighting[][] = [];
    let open: Sighting[][] = [];
    frames.forEach((frame, index) => {
        open = open.filter((track) => index - track[track.length - 1]!.index <= MAX_MISSED + 1);
        const boxes = frame.boxes.flatMap((box) => accept(box) ?? []);
        const pairs: { track: Sighting[]; box: VehicleBox; cost: number }[] = [];
        for (const track of open) {
            for (const box of boxes) {
                const cost = costOf(track[track.length - 1]!.box, box);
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

/** A vehicle that passes at the side grows and moves outward faster than `matchCost` allows. */
function passingCost(a: Rect, b: Rect, headingX: number): number | null {
    const growth = Math.log(b.h / a.h);
    const outward = Math.abs(b.x + b.w / 2 - headingX) - Math.abs(a.x + a.w / 2 - headingX);
    const size = Math.max(a.w, b.w);
    const isSameSide = (a.x + a.w / 2 - headingX) * (b.x + b.w / 2 - headingX) > 0;
    if (!isSameSide || growth < 0 || growth > 0.8 || outward < 0 || outward > 2 * size) return null;
    if (Math.abs(a.y + a.h - b.y - b.h) > size) return null;
    return 1 + outward / size + growth;
}

/** Behind the car, overtaken traffic shrinks and drifts toward the middle. */
function recedingCost(a: Rect, b: Rect, headingX: number): number | null {
    const shrink = Math.log(a.h / b.h);
    const inward = Math.abs(a.x + a.w / 2 - headingX) - Math.abs(b.x + b.w / 2 - headingX);
    const size = Math.max(a.w, b.w);
    const isSameSide = (a.x + a.w / 2 - headingX) * (b.x + b.w / 2 - headingX) > 0;
    if (!isSameSide || shrink < 0 || shrink > 0.8 || inward < 0 || inward > 2 * size) return null;
    if (Math.abs(a.y + a.h - b.y - b.h) > size) return null;
    return 1 + inward / size + shrink;
}

interface VehicleSize {
    widthM: number;
    isKnown: boolean;
    /** Plate-derived widths that may be used; null when the view rules out any measurement. */
    plateRange: readonly [number, number] | null;
}

/** Blends the class width with the plate-derived one, or falls back on the latter. */
function fusedSize(size: VehicleSize, plateM: number | null): VehicleSize {
    if (plateM === null || !size.plateRange) return size;
    const [min, max] = size.plateRange;
    if (plateM < min || plateM > max) return size;
    const widthM = size.isKnown ? size.widthM + (plateM - size.widthM) * PLATE_WEIGHT : plateM;
    return { ...size, widthM, isKnown: true };
}

function kindOf(track: readonly Sighting[]): VehicleKind {
    const votes: Record<VehicleKind, number> = { car: 0, motorcycle: 0, bus: 0, truck: 0 };
    for (const { box } of track) votes[box.kind] += box.score;
    return (Object.keys(votes) as VehicleKind[]).reduce((a, b) => (votes[b] > votes[a] ? b : a));
}

/** One size for the whole track, so a flickering class does not move the estimate. */
function sizeOf(track: readonly Sighting[], profile: DistanceProfile): VehicleSize {
    const kind = kindOf(track);
    const shape = median(track.map(({ box }) => box.h / box.w));
    if (kind === "motorcycle") return { widthM: MOTORCYCLE_WIDTH_M, isKnown: false, plateRange: null };
    const isRearView = shape >= profile.minCarShape && shape <= MAX_HEAVY_SHAPE;
    if (kind !== "car" && shape > MAX_CAR_SHAPE) {
        return { widthM: HEAVY_WIDTH_M, isKnown: isRearView, plateRange: isRearView ? HEAVY_RANGE_M : null };
    }
    // The detector has no class for vans. A tall "car" or a low bus has no
    // class width of its own, so only its plate can size it.
    if (kind !== "bus" && shape >= profile.minCarShape && shape <= MAX_CAR_SHAPE) {
        return { widthM: CAR_WIDTH_M, isKnown: true, plateRange: CAR_RANGE_M };
    }
    return { widthM: CAR_WIDTH_M, isKnown: false, plateRange: isRearView ? ANY_RANGE_M : null };
}

function measureTrack(
    track: readonly Sighting[],
    id: number,
    view: VehicleView,
    size: VehicleSize,
    isFaint: boolean,
    profile: DistanceProfile,
): Point[] {
    const isSure = size.isKnown && !isFaint;
    const focalPx = profile.focalPerWidth * view.width;
    const times = track.map((sighting) => sighting.t);
    const ranges = track.map(({ box }) => (focalPx * size.widthM) / box.w);
    // The offset in meters does not depend on the focal length.
    const offsets = track.map(
        ({ box }) => ((box.x + box.w / 2 - view.width * profile.headingShare) / box.w) * size.widthM,
    );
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
        const meters = rangeM - profile.cameraToBumperM;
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

function segmentsOf(byFrame: readonly Point[][], view: VehicleView, profile: DistanceProfile): DistanceSegment[] {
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
        current.push({
            t: lead.t,
            meters: Math.round((lead.rangeM - profile.cameraToBumperM) * 10) / 10,
            x: share(lead.box.x + lead.box.w / 2, view.width),
            y: share(lead.box.y + lead.box.h, view.height),
        });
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
