import { CAR_WIDTH_M, HEAVY_WIDTH_M } from "../following-distance/calibration.js";
import { iouOf } from "../plates/geometry.js";
import type { AnalyzerInput, VideoAnalyzer } from "./analyzer.js";
import { decodeFrames, probeFrameRate } from "./decode.js";
import { type Detection, sortScene } from "./detect.js";
import { addZoomed, DETAIL_SIDE, type FrameView, viewOf, zoomRegion } from "./detail.js";
import { type AreaOutline, areaPoints, outlineOf, steadyOutlines } from "./drivable-area.js";
import { hasMoved, smoothMotion, thumbnail } from "./ego-motion.js";
import { overlapArea, type Rect, type RgbImage } from "./image.js";
import { type MovingVehicle, type RoadSample, trackLanes } from "./lane-tracks.js";
import { readRoadScene, type RoadScene } from "./lanes.js";
import { localPerception } from "./local-perception.js";
import { type ConstructionSighting, findConstructionLines } from "./construction-lines.js";
import { type CrossLine, findCrossLines } from "./cross-lines.js";
import { addRoadMarkings } from "./marking-tracks.js";
import { addManeuvers } from "./maneuvers.js";
import type { CropJudge, Perception } from "./perception.js";
import { filledSightings, medianScore, offerCrop, type Sighting, type Track, Tracker } from "./track.js";
import { type DenseSource, SIGNAL_FPS } from "./turn-signals.js";
import {
    type AnalysisBox,
    type AnalysisFrame,
    type DetectedObject,
    emptyFrame,
    type LightState,
    VEHICLE_TYPES,
    type VehicleType,
    type VideoAnalysis,
} from "./types.js";
import { plausibleType } from "./vehicle-type.js";

const SAMPLE_FPS = 2;
const MIN_SAMPLE_FPS = 1;
/** Longer recordings are sampled less often, and only up to this many frames. */
const MAX_SAMPLES = 1200;
/** The sign detector is the costliest model per look; once a second is enough for things that stand still. */
const SIGN_FPS = 1;
/** Longer side of the frames the pipeline works on. */
const WORK_SIDE = 1280;
const CROPS_PER_TRACK = 3;
/** Upper bound of objects per recording that get a second look. */
const MAX_JUDGED = 300;
const PRUNE_EVERY = 50;
const MAX_LIGHTS = 4;
const MAX_ITEMS = 60;
const BURNED_IN_SEC = 10;

interface Rules {
    minSightings: number;
    minMedian: number;
    /** A single sighting this sure is kept too. */
    sureAlone?: number;
}

const VEHICLE_RULES: Rules = { minSightings: 2, minMedian: 0.4, sureAlone: 0.7 };
const PERSON_RULES: Rules = { minSightings: 2, minMedian: 0.4, sureAlone: 0.7 };
const SIGN_RULES: Rules = { minSightings: 2, minMedian: 0.5, sureAlone: 0.7 };
const LIGHT_RULES: Rules = { minSightings: 2, minMedian: 0.45, sureAlone: 0.7 };

interface Seen extends Detection {
    isStop?: boolean;
    state?: LightState;
}

export function analysisSampleRate(durationSec: number | null): number {
    if (!durationSec || durationSec <= 0) return SAMPLE_FPS;
    return Math.max(MIN_SAMPLE_FPS, Math.min(SAMPLE_FPS, MAX_SAMPLES / durationSec));
}

export function workingSize(width: number, height: number, maxSide = WORK_SIDE): { width: number; height: number } {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
    return { width: even(width), height: even(height) };
}

export const localVideoAnalyzer: VideoAnalyzer = {
    async analyze(input) {
        const rate = analysisSampleRate(input.durationSec);
        const fps = (await probeFrameRate(input.path)) ?? rate;
        const result = await analyzeFrames(sourceFrames(input, rate), input, rate, localPerception, denseFrames(input));
        return { ...result, fps };
    },
};

/** The denser pass for turn signals, read from the same file as `sourceFrames`. */
export function denseFrames(input: Pick<AnalyzerInput, "path" | "fallbackPath">): DenseSource {
    return async function* (part, width, height, count) {
        let hasFrames = false;
        try {
            for await (const frame of decodeFrames(input.path, width, height, SIGNAL_FPS, count, part)) {
                hasFrames = true;
                yield frame;
            }
            if (hasFrames || !input.fallbackPath) return;
        } catch (err) {
            if (hasFrames || !input.fallbackPath) throw err;
        }
        yield* decodeFrames(input.fallbackPath, width, height, SIGNAL_FPS, count, part);
    };
}

/** Frames of the original at its full size, or smaller ones of the fallback copy. */
export async function* sourceFrames(input: AnalyzerInput, rate: number): AsyncGenerator<RgbImage> {
    const decode = (path: string, maxSide: number) => {
        const { width, height } = workingSize(input.width, input.height, maxSide);
        return decodeFrames(path, width, height, rate, MAX_SAMPLES);
    };
    let hasFrames = false;
    try {
        for await (const frame of decode(input.path, DETAIL_SIDE)) {
            hasFrames = true;
            yield frame;
        }
        if (hasFrames || !input.fallbackPath) return;
    } catch (err) {
        if (hasFrames || !input.fallbackPath) throw err;
    }
    yield* decode(input.fallbackPath, WORK_SIDE);
}

/**
 * Frames larger than the working size lend their detail to small objects.
 * Without `dense` no turn signals are looked for.
 */
export async function analyzeFrames(
    source: AsyncIterable<RgbImage> | Iterable<RgbImage>,
    input: Pick<AnalyzerInput, "width" | "height" | "facing">,
    rate: number,
    see: Perception,
    dense?: DenseSource,
): Promise<Omit<VideoAnalysis, "videoId" | "fps">> {
    const signEvery = Math.max(1, Math.round(rate / SIGN_FPS));
    // Ahead, things mostly come closer; behind the car they move away.
    const sizes = (fast: number, slow: number) =>
        input.facing === "front" ? { maxGrowth: fast, maxShrink: slow } : { maxGrowth: slow, maxShrink: fast };
    const work = workingSize(input.width, input.height);
    const side = Math.max(work.width, work.height);
    const vehicles = new Tracker<Seen>({
        maxShift: 1.2,
        minReach: side * 0.03,
        ...sizes(2.5, 1.5),
        maxDrift: 1.4,
        maxMissed: 2,
    });
    const people = new Tracker<Seen>({
        maxShift: 1.5,
        minReach: side * 0.04,
        ...sizes(2, 1.6),
        maxDrift: 1.4,
        maxMissed: 2,
    });
    const fixed = { maxShift: 5, minReach: side * 0.12, maxReach: side * 0.25, maxReshape: 1.8, maxDrift: 1.6 };
    const signs = new Tracker<Seen>({ ...fixed, ...sizes(3, 1.6), maxMissed: 1 });
    const lights = new Tracker<Seen>({ ...fixed, ...sizes(3, 1.6), maxMissed: 1 });
    const road: RoadSample[] = [];
    const crossSeen: CrossLine[][] = [];
    const buildSeen: ConstructionSighting[][] = [];
    const outlines: (AreaOutline | null)[] = [];
    const motion: boolean[] = [];
    let previous: Float32Array | null = null;
    let size = { width: 1, height: 1 };
    let count = 0;
    let horizon: number | null = null;

    for await (const decoded of source) {
        const view = viewOf(decoded, work);
        const { image } = view;
        const index = count;
        count += 1;
        size = { width: image.width, height: image.height };
        const scene = sortScene(await see.roadUsers(image), image.width, image.height);
        const moving = scene.filter((d) => d.kind !== "light" && d.kind !== "stop");

        const small = thumbnail(image);
        const shares = moving.map((d) => ({
            x: d.x / image.width,
            y: d.y / image.height,
            w: d.w / image.width,
            h: d.h / image.height,
        }));
        motion.push(previous ? hasMoved(previous, small, shares) : false);
        if (index === 1) motion[0] = motion[1]!;
        previous = small;

        const cars = moving.filter((d) => d.kind !== "person" && d.kind !== "cyclist");
        keepCrops(vehicles.add(index, cars), cars, index, view, see.vehicleType ?? see.vehicleView);
        if (index % PRUNE_EVERY === PRUNE_EVERY - 1) pruneCrops(vehicles.tracks, VEHICLE_RULES);
        people.add(
            index,
            moving.filter((d) => d.kind === "person" || d.kind === "cyclist"),
        );

        if (index % signEvery === 0) {
            const step = index / signEvery;
            let signals = await see.signs(image);
            const region = zoomRegion(view, horizon);
            if (region) signals = addZoomed(signals, await see.signs(view.detail, region), region, view);
            const found = mergeSignals(signals, scene, cars, image);
            const signBoxes = found.filter((d) => d.kind === "sign");
            signs.add(step, signBoxes);
            const lightBoxes = found.filter((d) => d.kind === "light").sort((a, b) => b.w * b.h - a.w * a.h);
            for (const [i, light] of lightBoxes.entries()) {
                light.state = i < MAX_LIGHTS ? await see.lightState(view.detail, view.inDetail(light)) : "unknown";
            }
            lights.add(step, lightBoxes);
        }

        const masks = await see.road(image);
        const surface = readRoadScene(masks, image, moving);
        horizon = surface.horizon ?? horizon;
        road.push({ index, scene: compactScene(surface) });
        outlines.push(outlineOf(masks));
        // Cross lines are read from the picture. The lane reader drops them.
        // Only the upper part of a vehicle hides paint. Its lower edge often sits on the line.
        const covers = moving.map((box) => ({ ...box, h: box.h * 0.55 }));
        crossSeen.push(findCrossLines(image, masks, horizon, covers));
        buildSeen.push(findConstructionLines(image, masks, horizon));
    }

    const frames = Array.from({ length: count }, (_, i) => emptyFrame(Math.round((i / rate) * 1000) / 1000));
    const sx = input.width / size.width;
    const sy = input.height / size.height;
    const objectOf = (id: string, box: Seen): DetectedObject => ({
        id,
        box: scaled(box, sx, sy, input.width, input.height),
        confidence: Math.round(Math.min(1, box.score) * 100) / 100,
    });
    const place = <T>(list: T[], item: T) => {
        if (list.length < MAX_ITEMS) list.push(item);
    };

    const keptVehicles = kept(vehicles.tracks, VEHICLE_RULES);
    const judged = largest(keptVehicles);
    const traffic: MovingVehicle[] = [];
    for (const [n, track] of keptVehicles.entries()) {
        const detected: VehicleType = VEHICLE_TYPES.find((known) => known === majority(track)) ?? "other";
        const crops = cropsOf(track);
        const closer = see.vehicleType && judged.has(track) ? await see.vehicleType.judge(crops, detected) : null;
        const view = see.vehicleView && judged.has(track) ? await see.vehicleView.judge(crops, null) : null;
        const type =
            closer ??
            plausibleType(
                detected,
                track.sightings.map(({ box }) => box),
                size.width,
            );
        for (const { index, box } of filledSightings(track)) {
            place(frames[index]!.vehicles, { ...objectOf(`v${n + 1}`, box), type });
        }
        if (type === "motorcycle") continue;
        traffic.push({
            scale: type === "truck" || type === "bus" ? HEAVY_WIDTH_M / CAR_WIDTH_M : 1,
            samples: track.sightings.map(({ index, box }) => ({
                index,
                x: (box.x + box.w / 2) / size.width,
                bottom: (box.y + box.h) / size.height,
                w: box.w / size.width,
                h: box.h / size.width,
            })),
            ...(view ? { view } : {}),
        });
    }

    let walkers = 0;
    let riders = 0;
    for (const track of kept(people.tracks, PERSON_RULES)) {
        const isRider = majority(track) === "cyclist";
        const id = isRider ? `c${++riders}` : `p${++walkers}`;
        for (const { index, box } of filledSightings(track)) {
            const frame = frames[index]!;
            place(isRider ? frame.cyclists : frame.pedestrians, objectOf(id, box));
        }
    }

    const isMoving = smoothMotion(motion);
    const isFixedToCamera = (track: Track<Seen>) => burnedIn(track, signEvery, rate, isMoving);
    const keptSigns = kept(signs.tracks, SIGN_RULES).filter((track) => !isFixedToCamera(track));
    for (const [n, track] of keptSigns.entries()) {
        // TODO: name further kinds of signs once a classifier rejects unknown ones reliably.
        const stops = track.sightings.filter(({ box }) => box.isStop).length;
        const isStop = stops >= Math.min(2, track.sightings.length) && stops >= track.sightings.length * 0.4;
        const label = isStop ? "stop" : null;
        for (const { index, box } of spread(filledSightings(track), signEvery, count)) {
            place(frames[index]!.trafficSigns, { ...objectOf(`s${n + 1}`, box), ...(label ? { label } : {}) });
        }
    }

    const keptLights = kept(lights.tracks, LIGHT_RULES).filter((track) => !isFixedToCamera(track));
    for (const [n, track] of keptLights.entries()) {
        const states = smoothStates(track.sightings.map(({ box }) => box.state ?? "unknown"));
        const sightings = track.sightings.map((s, i) => ({ ...s, box: { ...s.box, state: states[i]! } }));
        for (const { index, box } of spread(filledSightings({ sightings, crops: [] }), signEvery, count)) {
            place(frames[index]!.trafficLights, { ...objectOf(`tl${n + 1}`, box), state: box.state ?? "unknown" });
        }
    }

    const lanes = trackLanes(road, traffic, (i) => isMoving[i] ?? false, {
        stepSec: 1 / rate,
        width: input.width,
        height: input.height,
        facing: input.facing,
    });
    for (const [index, { lanes: directed, undirected }] of lanes) {
        const frame: AnalysisFrame = frames[index]!;
        frame.lanes = directed;
        if (undirected.length > 0) frame.roadMarkings = undirected;
    }
    steadyOutlines(outlines).forEach((outline, index) => {
        if (outline) frames[index]!.drivableArea = areaPoints(outline, input.width, input.height);
    });
    addRoadMarkings(
        frames,
        crossSeen,
        buildSeen,
        frames.map((frame) => [...frame.lanes, ...(frame.roadMarkings ?? [])]),
        { sx, sy, width: input.width, height: input.height },
        (i) => isMoving[i] ?? false,
    );
    await addManeuvers(
        frames,
        { width: input.width, height: input.height, facing: input.facing, isMoving: (i) => isMoving[i] ?? false },
        dense ? { size: work, source: dense } : undefined,
    );
    return { width: input.width, height: input.height, frames };
}

/**
 * Adds what only the road-user detector saw and drops signs on vehicles and
 * the strips of text cameras burn into the upper and lower edge.
 */
function mergeSignals(
    found: readonly Detection<"sign" | "light">[],
    scene: readonly Seen[],
    cars: readonly Rect[],
    frame: { width: number; height: number },
): Seen[] {
    const out: Seen[] = [];
    for (const d of [...found].sort((p, q) => q.score - p.score)) {
        if (!out.some((other) => iouOf(other, d) > 0.5)) out.push({ ...d });
    }
    for (const extra of scene) {
        if (extra.kind !== "light" && extra.kind !== "stop") continue;
        const kind = extra.kind === "stop" ? "sign" : "light";
        const same = out.find((d) => iouOf(d, extra) > 0.3);
        if (same) {
            if (same.kind !== kind && extra.score <= same.score) continue;
            same.kind = kind;
            same.score = Math.max(same.score, extra.score);
            if (kind === "sign") same.isStop = true;
        } else if (extra.score >= 0.4) out.push({ ...extra, kind, isStop: kind === "sign" });
    }
    return out.filter((d) => {
        const isAtEdge = d.y < frame.height * 0.08 || d.y + d.h > frame.height * 0.92;
        if (isAtEdge && d.w > d.h * 4) return false;
        return !cars.some((car) => overlapArea(d, car) > 0.8 * d.w * d.h && d.y + d.h / 2 > car.y + car.h * 0.3);
    });
}

/** A box that stays put for seconds of driving is part of the camera's own overlay. */
function burnedIn(track: Track<Seen>, every: number, rate: number, isMoving: readonly boolean[]): boolean {
    const { sightings } = track;
    const first = sightings[0]!;
    const last = sightings[sightings.length - 1]!;
    if (((last.index - first.index) * every) / rate < BURNED_IN_SEC) return false;
    const moving = sightings.filter(({ index }) => isMoving[index * every]).length;
    return moving >= sightings.length * 0.8 && sightings.every(({ box }) => iouOf(box, first.box) > 0.6);
}

function keepCrops(
    tracks: readonly Track<Seen>[],
    boxes: readonly Seen[],
    index: number,
    { image, detail, inDetail }: FrameView,
    judge: Pick<CropJudge<unknown, unknown>, "minSize" | "cut"> | undefined,
): void {
    if (!judge) return;
    boxes.forEach((box, i) => {
        if (box.kind === "motorcycle" || Math.min(box.w, box.h) < judge.minSize) return;
        const isCut = box.x < 2 || box.x + box.w > image.width - 2;
        const quality = Math.sqrt(box.w * box.h) * box.score * (isCut ? 0.5 : 1);
        offerCrop(tracks[i]!, index, quality, CROPS_PER_TRACK, () => judge.cut(detail, inDetail(box)));
    });
}

function cropsOf(track: Track<Seen>): Uint8Array[] {
    return track.crops.map((crop) => crop.pixels);
}

/** Frees the crops of vehicles that will get no second look, which bounds memory on long recordings. */
function pruneCrops(tracks: readonly Track<Seen>[], rules: Rules): void {
    const held = tracks.filter((track) => track.crops.length > 0);
    if (held.length <= MAX_JUDGED) return;
    const keep = largest(kept(held, rules));
    // The newest tracks may still qualify.
    for (const track of held.slice(-50)) keep.add(track);
    for (const track of held) if (!keep.has(track)) track.crops = [];
}

function largest(tracks: readonly Track<Seen>[]): Set<Track<Seen>> {
    const best = (track: Track<Seen>) => Math.max(...track.crops.map((crop) => crop.quality));
    return new Set(
        tracks
            .filter((track) => track.crops.length > 0)
            .sort((a, b) => best(b) - best(a))
            .slice(0, MAX_JUDGED),
    );
}

function kept(tracks: readonly Track<Seen>[], rules: Rules): Track<Seen>[] {
    return tracks.filter((track) => {
        const score = medianScore(track);
        if (track.sightings.length >= rules.minSightings) return score >= rules.minMedian;
        return rules.sureAlone !== undefined && score >= rules.sureAlone;
    });
}

function majority(track: Track<Seen>): string {
    const votes = new Map<string, number>();
    for (const { box } of track.sightings) votes.set(box.kind, (votes.get(box.kind) ?? 0) + box.score);
    return [...votes].sort((a, b) => b[1] - a[1])[0]![0];
}

/** Fills single unread moments between equal readings and drops single odd ones. */
export function smoothStates(states: readonly LightState[]): LightState[] {
    return states.map((state, i) => {
        const before = states[i - 1];
        const after = states[i + 1];
        if (before && before === after && before !== "unknown") return before;
        if (state === "unknown") return state;
        const around = [before, after].filter((s) => s !== undefined);
        if (around.length === 2 && around.every((s) => s !== state)) return "unknown";
        return state;
    });
}

/** Maps sightings of a sparser pass back onto the samples. */
function spread(sightings: Sighting<Seen>[], every: number, count: number): Sighting<Seen>[] {
    if (every === 1) return sightings;
    const mapped = filledSightings({ sightings: sightings.map((s) => ({ ...s, index: s.index * every })), crops: [] });
    const end = mapped[mapped.length - 1]!;
    const before = sightings[sightings.length - 2]?.box;
    // Only a box that hardly moves is still there a moment later.
    if (before && iouOf(before, end.box) < 0.3) return mapped;
    for (let i = 1; i < every && end.index + i < count; i += 1) mapped.push({ ...end, index: end.index + i });
    return mapped;
}

function scaled(box: Rect, sx: number, sy: number, width: number, height: number): AnalysisBox {
    const x = Math.min(width - 1, Math.max(0, Math.round(box.x * sx)));
    const y = Math.min(height - 1, Math.max(0, Math.round(box.y * sy)));
    const w = Math.max(1, Math.min(width - x, Math.round(box.w * sx)));
    const h = Math.max(1, Math.min(height - y, Math.round(box.h * sy)));
    return [x, y, w, h];
}

/** Keeps a coarse copy of the drivable area, since every sample stays in memory. */
function compactScene(scene: RoadScene): RoadScene {
    const cols = 64;
    const rows = 36;
    const cells = new Uint8Array(cols * rows);
    for (let i = 0; i < cells.length; i += 1) {
        cells[i] = scene.isDrivable(((i % cols) + 0.5) / cols, (Math.floor(i / cols) + 0.5) / rows) ? 1 : 0;
    }
    return {
        lines: scene.lines,
        horizon: scene.horizon,
        isDrivable: (x, y) => {
            const col = Math.floor(x * cols);
            const row = Math.floor(y * rows);
            return col >= 0 && row >= 0 && col < cols && row < rows && cells[row * cols + col] === 1;
        },
    };
}
