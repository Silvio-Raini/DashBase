import { iouOf } from "../plates/geometry.js";
import type { AnalyzerInput, VideoAnalyzer } from "./analyzer.js";
import { decodeFrames, probeFrameRate } from "./decode.js";
import { type Detection, sortScene } from "./detect.js";
import { hasMoved, smoothMotion, thumbnail } from "./ego-motion.js";
import { overlapArea, type Rect, type RgbImage } from "./image.js";
import { type MovingVehicle, type RoadSample, trackLanes } from "./lane-tracks.js";
import { readRoadScene, type RoadScene } from "./lanes.js";
import { localPerception } from "./local-perception.js";
import type { CropJudge, Perception } from "./perception.js";
import { filledSightings, medianScore, offerCrop, type Sighting, type Track, Tracker } from "./track.js";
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

const SAMPLE_FPS = 2;
const MIN_SAMPLE_FPS = 1;
/** Longer recordings are sampled less often, and only up to this many frames. */
const MAX_SAMPLES = 1200;
/** Signs, lights and lanes are looked for in every n-th sample. */
const SIGN_EVERY = 1;
const ROAD_EVERY = 1;
/** Longer side of the frames the pipeline works on. */
const WORK_SIDE = 1280;
const CROPS_PER_TRACK = 3;
/** Upper bound of objects per recording that get a second look. */
const MAX_JUDGED = 300;
const MAX_LIGHTS = 6;
const MAX_ITEMS = 60;

interface Rules {
    minSightings: number;
    minMedian: number;
    /** A single sighting this sure is kept too. */
    sureAlone?: number;
}

const VEHICLE_RULES: Rules = { minSightings: 2, minMedian: 0.4, sureAlone: 0.7 };
const PERSON_RULES: Rules = { minSightings: 2, minMedian: 0.4, sureAlone: 0.7 };
const SIGN_RULES: Rules = { minSightings: 2, minMedian: 0.5, sureAlone: 0.8 };
const LIGHT_RULES: Rules = { minSightings: 2, minMedian: 0.45, sureAlone: 0.8 };

interface Seen extends Detection {
    isStop?: boolean;
    state?: LightState;
}

export function analysisSampleRate(durationSec: number | null): number {
    if (!durationSec || durationSec <= 0) return SAMPLE_FPS;
    return Math.max(MIN_SAMPLE_FPS, Math.min(SAMPLE_FPS, MAX_SAMPLES / durationSec));
}

export function workingSize(width: number, height: number): { width: number; height: number } {
    const scale = Math.min(1, WORK_SIDE / Math.max(width, height));
    const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
    return { width: even(width), height: even(height) };
}

export const localVideoAnalyzer: VideoAnalyzer = {
    async analyze(input) {
        const size = workingSize(input.width, input.height);
        const rate = analysisSampleRate(input.durationSec);
        const fps = (await probeFrameRate(input.path)) ?? rate;
        const frames = decodeFrames(input.path, size.width, size.height, rate, MAX_SAMPLES);
        return { ...(await analyzeFrames(frames, input, rate, localPerception)), fps };
    },
};

export async function analyzeFrames(
    source: AsyncIterable<RgbImage> | Iterable<RgbImage>,
    input: Pick<AnalyzerInput, "width" | "height" | "facing">,
    rate: number,
    see: Perception,
): Promise<Omit<VideoAnalysis, "videoId" | "fps">> {
    const vehicles = new Tracker<Seen>({ maxShift: 1.2, minReach: 40, maxGrowth: 2.2, maxMissed: 2 });
    const people = new Tracker<Seen>({ maxShift: 1.5, minReach: 50, maxGrowth: 2, maxMissed: 2 });
    const signs = new Tracker<Seen>({ maxShift: 4, minReach: 100, maxGrowth: 2.2, maxMissed: 1 });
    const lights = new Tracker<Seen>({ maxShift: 3, minReach: 80, maxGrowth: 2, maxMissed: 1 });
    const road: RoadSample[] = [];
    const motion: boolean[] = [];
    let previous: Float32Array | null = null;
    let size = { width: 1, height: 1 };
    let count = 0;

    for await (const image of source) {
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
        keepCrops(vehicles.add(index, cars), cars, index, image, see.vehicleType, (d) => d.kind !== "motorcycle");
        people.add(
            index,
            moving.filter((d) => d.kind === "person" || d.kind === "cyclist"),
        );

        if (index % SIGN_EVERY === 0) {
            const step = index / SIGN_EVERY;
            const found = mergeSignals(await see.signs(image), scene, cars);
            const signBoxes = found.filter((d) => d.kind === "sign");
            keepCrops(signs.add(step, signBoxes), signBoxes, step, image, see.signLabel, () => true);
            const lightBoxes = found.filter((d) => d.kind === "light").sort((a, b) => b.w * b.h - a.w * a.h);
            for (const [i, light] of lightBoxes.entries()) {
                light.state = i < MAX_LIGHTS ? await see.lightState(image, light) : "unknown";
            }
            lights.add(step, lightBoxes);
        }

        if (index % ROAD_EVERY === 0) {
            road.push({ index, scene: compactScene(readRoadScene(await see.road(image), image, moving)) });
        }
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
    for (const [n, track] of keptVehicles.entries()) {
        let type: VehicleType = VEHICLE_TYPES.find((known) => known === majority(track)) ?? "other";
        if (see.vehicleType && judged.has(track)) type = (await see.vehicleType.judge(cropsOf(track), type)) ?? type;
        for (const { index, box } of filledSightings(track)) {
            place(frames[index]!.vehicles, { ...objectOf(`v${n + 1}`, box), type });
        }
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

    const keptSigns = kept(signs.tracks, SIGN_RULES);
    const readSigns = largest(keptSigns);
    for (const [n, track] of keptSigns.entries()) {
        let label = see.signLabel && readSigns.has(track) ? await see.signLabel.judge(cropsOf(track), null) : null;
        const stops = track.sightings.filter(({ box }) => box.isStop).length;
        if (!label && stops >= Math.min(2, track.sightings.length) && stops >= track.sightings.length * 0.4) {
            label = "stop";
        }
        for (const { index, box } of spread(filledSightings(track), SIGN_EVERY, count)) {
            place(frames[index]!.trafficSigns, { ...objectOf(`s${n + 1}`, box), ...(label ? { label } : {}) });
        }
    }

    for (const [n, track] of kept(lights.tracks, LIGHT_RULES).entries()) {
        const states = smoothStates(track.sightings.map(({ box }) => box.state ?? "unknown"));
        const sightings = track.sightings.map((s, i) => ({ ...s, box: { ...s.box, state: states[i]! } }));
        for (const { index, box } of spread(filledSightings({ sightings, crops: [] }), SIGN_EVERY, count)) {
            place(frames[index]!.trafficLights, { ...objectOf(`tl${n + 1}`, box), state: box.state ?? "unknown" });
        }
    }

    const isMoving = smoothMotion(motion);
    const traffic: MovingVehicle[] = keptVehicles.map((track) => ({
        samples: track.sightings.map(({ index, box }) => ({
            index,
            x: (box.x + box.w / 2) / size.width,
            bottom: (box.y + box.h) / size.height,
            w: box.w / size.width,
            h: box.h / size.height,
        })),
    }));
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
    return { width: input.width, height: input.height, frames };
}

/** Adds what only the road-user detector saw and drops signals painted on vehicles. */
function mergeSignals(found: readonly Detection<"sign" | "light">[], scene: readonly Seen[], cars: readonly Rect[]): Seen[] {
    const out: Seen[] = found.map((d) => ({ ...d }));
    for (const extra of scene) {
        if (extra.kind !== "light" && extra.kind !== "stop") continue;
        const kind = extra.kind === "stop" ? "sign" : "light";
        const same = out.find((d) => d.kind === kind && iouOf(d, extra) > 0.3);
        if (same) {
            same.score = Math.max(same.score, extra.score);
            if (kind === "sign") same.isStop = true;
        } else if (extra.score >= 0.4) out.push({ ...extra, kind, isStop: kind === "sign" });
    }
    return out.filter(
        (d) =>
            !cars.some(
                (car) => overlapArea(d, car) > 0.8 * d.w * d.h && d.y + d.h / 2 > car.y + car.h * 0.3,
            ),
    );
}

function keepCrops(
    tracks: readonly Track<Seen>[],
    boxes: readonly Seen[],
    index: number,
    image: RgbImage,
    judge: Pick<CropJudge<unknown, unknown>, "minSize" | "cut"> | undefined,
    isWanted: (box: Seen) => boolean,
): void {
    if (!judge) return;
    boxes.forEach((box, i) => {
        if (!isWanted(box) || Math.max(box.w, box.h) < judge.minSize) return;
        const isCut = box.x < 2 || box.x + box.w > image.width - 2;
        const quality = Math.sqrt(box.w * box.h) * box.score * (isCut ? 0.5 : 1);
        offerCrop(tracks[i]!, index, quality, CROPS_PER_TRACK, () => judge.cut(image, box));
    });
}

function cropsOf(track: Track<Seen>): Uint8Array[] {
    return track.crops.map((crop) => crop.pixels);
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
