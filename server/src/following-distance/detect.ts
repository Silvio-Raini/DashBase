import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { iouOf } from "../plates/geometry.js";
import { type OnnxModel, openOnnxModel } from "../plates/onnx.js";
import type { DistanceFacing } from "./calibration.js";
import {
    isInMeasuredPart,
    type Rect,
    type VehicleBox,
    type VehicleFrame,
    type VehicleKind,
    type VehicleView,
} from "./estimate.js";

// Fixed by the export of the model; see server/models/NOTICE.
const MODEL_FILE = "rtmdet-tiny-vehicles.onnx";
// The scale keeps far vehicles measurable. One pass covers about 70 % of the
// frame height, which pays for most of the full width.
const INPUT_W = 800;
const INPUT_H = 320;
const KINDS: readonly VehicleKind[] = ["car", "motorcycle", "bus", "truck"];
const ROW = 4 + KINDS.length;

const MIN_SCORE = 0.3;
const MAX_OVERLAP = 0.5;
const MAX_BOXES = 30;
/** A box this close to the edge of a pass, in input pixels, may be cut off there. */
const EDGE = 6;
const MIN_SECOND_LOOK_SCORE = 0.45;
/** Boxes are measured in a frame of this width, whatever the recording's resolution. */
const VIEW_W = 1920;

const SAMPLE_FPS = 2;
const MIN_SAMPLE_FPS = 1;
/** Longer recordings are sampled less often, and only up to this many frames. */
const MAX_SAMPLES = 1800;

let modelPromise: Promise<OnnxModel> | null = null;

export function vehicleModelPath(): string | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
        resolve(here, "../../models"),
        resolve(process.cwd(), "models"),
        resolve(process.cwd(), "server/models"),
    ];
    for (const candidate of candidates) {
        const path = resolve(candidate, MODEL_FILE);
        if (existsSync(path)) return path;
    }
    return null;
}

export function assertVehicleModel(): void {
    if (!vehicleModelPath()) throw new Error("vehicle model missing");
}

export async function closeVehicleDetector(): Promise<void> {
    const pending = modelPromise;
    modelPromise = null;
    if (pending) await (await pending).close();
}

/** The detector looks across the full width of the frame. */
export function vehicleView(width: number, height: number): VehicleView {
    const viewH = (VIEW_W * height) / width;
    return { width: VIEW_W, height: viewH, region: { x: 0, y: 0, w: VIEW_W, h: viewH } };
}

/** Height of the whole frame at the scale of the model input. */
function frameRows(view: VehicleView): number {
    return Math.max(INPUT_H, Math.round((INPUT_W * view.height) / view.width));
}

/** The part of the frame one pass sees, starting at `row` of the scaled frame. */
export function passRegion(view: VehicleView, row: number): Rect {
    const scale = view.height / frameRows(view);
    return { x: 0, y: row * scale, w: view.width, h: INPUT_H * scale };
}

export function sampleRate(durationSec: number | null): number {
    if (!durationSec || durationSec <= 0) return SAMPLE_FPS;
    return Math.max(MIN_SAMPLE_FPS, Math.min(SAMPLE_FPS, MAX_SAMPLES / durationSec));
}

export interface VehicleScan {
    frames: VehicleFrame[];
    view: VehicleView;
}

export interface VehicleScanner {
    scan(input: {
        path: string;
        width: number;
        height: number;
        durationSec: number | null;
        facing?: DistanceFacing;
    }): Promise<VehicleScan>;
}

export const localVehicleScanner: VehicleScanner = {
    async scan({ path, width, height, durationSec, facing = "front" }) {
        const modelPath = vehicleModelPath();
        if (!modelPath) throw new Error("vehicle model missing");
        modelPromise ??= openOnnxModel(modelPath).catch((err: unknown) => {
            modelPromise = null;
            throw err;
        });
        const model = await modelPromise;
        const view = vehicleView(width, height);
        const fps = sampleRate(durationSec);
        const frames: VehicleFrame[] = [];
        const rows = frameRows(view);
        const lower = passRegion(view, rows - INPUT_H);
        const upper = passRegion(view, 0);
        const look = async (pixels: Uint8Array, row: number, region: Rect) => {
            const data = pixels.subarray(row * INPUT_W * 3, (row + INPUT_H) * INPUT_W * 3);
            const output = await model.run("image", { type: "uint8", data, dims: [1, INPUT_H, INPUT_W, 3] });
            const tensor = output.detections;
            if (!tensor || tensor.dims[1] !== ROW) throw new Error("vehicle model output missing");
            return decodeDetections(tensor.data, region);
        };
        let isHigh = false;
        for await (const pixels of decodeFrames(path, rows, fps)) {
            const lookLow = () => look(pixels, rows - INPUT_H, lower);
            const lookHigh = () => look(pixels, 0, upper);
            let boxes = await (isHigh ? lookHigh() : lookLow());
            if (lower.y > 0 && needsSecondLook(boxes, isHigh, lower, upper, view, facing)) {
                const below = isHigh ? await lookLow() : boxes;
                const above = isHigh ? boxes : await lookHigh();
                boxes = mergeLooks(below, above, lower, upper);
                isHigh = fitsHigh(boxes, lower, upper, view, facing);
            }
            frames.push({ t: frames.length / fps, boxes });
        }
        return { frames, view };
    },
};

function edgeOf(region: Rect): number {
    return (EDGE * region.h) / INPUT_H;
}

function sureAhead(boxes: readonly VehicleBox[], view: VehicleView, facing: DistanceFacing): VehicleBox[] {
    return boxes.filter((box) => box.score >= MIN_SECOND_LOOK_SCORE && isInMeasuredPart(box, view, facing));
}

const reachesAbove = (box: Rect, lower: Rect) => box.y <= lower.y + edgeOf(lower);
const reachesBelow = (box: Rect, upper: Rect) => box.y + box.h >= upper.y + upper.h - edgeOf(upper);

/**
 * One pass leaves out part of the frame height. A cut-off roof would make a
 * close truck look like a car, so a vehicle ahead at the inner edge of the
 * pass calls for a second look at the rest. So does a raised pass that no
 * longer has a reason to stay up.
 */
export function needsSecondLook(
    boxes: readonly VehicleBox[],
    isHigh: boolean,
    lower: Rect,
    upper: Rect,
    view: VehicleView,
    facing: DistanceFacing = "front",
): boolean {
    const ahead = sureAhead(boxes, view, facing);
    if (!isHigh) return ahead.some((box) => reachesAbove(box, lower));
    return ahead.some((box) => reachesBelow(box, upper)) || !ahead.some((box) => reachesAbove(box, lower));
}

/** Whether the next frame is better served by the upper pass, as with a camera tilted down. */
export function fitsHigh(
    boxes: readonly VehicleBox[],
    lower: Rect,
    upper: Rect,
    view: VehicleView,
    facing: DistanceFacing = "front",
): boolean {
    const ahead = sureAhead(boxes, view, facing);
    return ahead.some((box) => reachesAbove(box, lower)) && !ahead.some((box) => reachesBelow(box, upper));
}

/**
 * Adds what the upper pass saw above the lower one. Boxes of the lower pass
 * keep their width and lower edge, which the estimate rests on.
 */
export function mergeLooks(
    below: readonly VehicleBox[],
    above: readonly VehicleBox[],
    lower: Rect,
    upper: Rect,
): VehicleBox[] {
    const edge = edgeOf(lower);
    const upperEnd = upper.y + upper.h;
    const shared = (box: Rect): Rect => {
        const top = Math.max(box.y, lower.y);
        return { x: box.x, y: top, w: box.w, h: Math.max(0, Math.min(box.y + box.h, upperEnd) - top) };
    };
    const merged = [...below];
    for (const high of above) {
        if (high.y > lower.y + edge) continue;
        let match = -1;
        let overlap = MAX_OVERLAP;
        below.forEach((low, i) => {
            const iou = iouOf(shared(low), shared(high));
            if (iou > overlap) [match, overlap] = [i, iou];
        });
        const low = below[match];
        if (low) {
            const top = Math.min(low.y, high.y);
            merged[match] = { ...low, y: top, h: low.y + low.h - top, score: Math.max(low.score, high.score) };
        } else if (high.y + high.h < upperEnd - edge) {
            merged.push(high);
        }
    }
    return merged.sort((a, b) => b.score - a.score).slice(0, MAX_BOXES);
}

/** Turns model rows (x1, y1, x2, y2, one score per kind) into boxes, one per vehicle. */
export function decodeDetections(data: ArrayLike<number>, region: Rect): VehicleBox[] {
    const sx = region.w / INPUT_W;
    const sy = region.h / INPUT_H;
    const found: VehicleBox[] = [];
    for (let row = 0; row + ROW <= data.length; row += ROW) {
        let best = 0;
        for (let k = 1; k < KINDS.length; k += 1) if (data[row + 4 + k]! > data[row + 4 + best]!) best = k;
        const score = data[row + 4 + best]!;
        if (!(score >= MIN_SCORE)) continue;
        const left = clamp(data[row]!, INPUT_W);
        const top = clamp(data[row + 1]!, INPUT_H);
        const right = clamp(data[row + 2]!, INPUT_W);
        const bottom = clamp(data[row + 3]!, INPUT_H);
        if (right <= left || bottom <= top) continue;
        found.push({
            x: region.x + left * sx,
            y: region.y + top * sy,
            w: (right - left) * sx,
            h: (bottom - top) * sy,
            kind: KINDS[best]!,
            score,
        });
    }
    found.sort((a, b) => b.score - a.score);
    const kept: VehicleBox[] = [];
    for (const box of found) {
        if (kept.length >= MAX_BOXES) break;
        if (!kept.some((other) => iouOf(other, box) > MAX_OVERLAP)) kept.push(box);
    }
    return kept;
}

function clamp(value: number, max: number): number {
    return Math.min(max, Math.max(0, value));
}

/** Yields each sampled frame as packed BGR pixels. */
async function* decodeFrames(path: string, rows: number, fps: number): AsyncGenerator<Uint8Array> {
    // The default rounding would take a frame up to half a step late.
    const filter = [`fps=${fps}:round=up`, `scale=${INPUT_W}:${rows}:flags=area`, "format=bgr24"].join(",");
    const child = spawn(
        "ffmpeg",
        ["-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:v:0", "-vf", filter].concat([
            "-frames:v",
            String(MAX_SAMPLES),
            "-f",
            "rawvideo",
            "pipe:1",
        ]),
        { stdio: ["ignore", "pipe", "ignore"] },
    );
    const closed = new Promise<number>((done) => {
        child.on("close", (code) => done(code ?? 1));
        child.on("error", () => done(1));
    });
    const bytes = INPUT_W * rows * 3;
    let frame = new Uint8Array(bytes);
    let filled = 0;
    let count = 0;
    try {
        for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
            let offset = 0;
            while (offset < chunk.byteLength) {
                const taken = Math.min(bytes - filled, chunk.byteLength - offset);
                frame.set(chunk.subarray(offset, offset + taken), filled);
                filled += taken;
                offset += taken;
                if (filled < bytes) continue;
                count += 1;
                yield frame;
                frame = new Uint8Array(bytes);
                filled = 0;
            }
        }
        if ((await closed) !== 0 && count === 0) throw new Error("video decode failed");
    } finally {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
        child.stdout.destroy();
    }
}
