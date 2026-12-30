import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { iouOf } from "../plates/geometry.js";
import { type OnnxModel, openOnnxModel } from "../plates/onnx.js";
import type { VehicleBox, VehicleFrame, VehicleKind, VehicleView } from "./estimate.js";

// Fixed by the export of the model; see server/models/NOTICE.
const MODEL_FILE = "rtmdet-tiny-vehicles.onnx";
const INPUT_W = 480;
const INPUT_H = 384;
const KINDS: readonly VehicleKind[] = ["car", "motorcycle", "bus", "truck"];
const ROW = 4 + KINDS.length;

/** The detector looks at the middle of the frame, down to its lower edge. */
const REGION_SHARE = 0.6;
const MIN_SCORE = 0.3;
const MAX_OVERLAP = 0.5;
const MAX_BOXES = 20;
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

export function vehicleView(width: number, height: number): VehicleView {
    const viewH = (VIEW_W * height) / width;
    const w = VIEW_W * REGION_SHARE;
    const h = Math.min(viewH, (w * INPUT_H) / INPUT_W);
    return { width: VIEW_W, height: viewH, region: { x: (VIEW_W - w) / 2, y: viewH - h, w, h } };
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
    scan(input: { path: string; width: number; height: number; durationSec: number | null }): Promise<VehicleScan>;
}

export const localVehicleScanner: VehicleScanner = {
    async scan({ path, width, height, durationSec }) {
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
        for await (const pixels of decodeRegion(path, view, fps)) {
            const output = await model.run("image", { type: "uint8", data: pixels, dims: [1, INPUT_H, INPUT_W, 3] });
            const tensor = output.detections;
            if (!tensor || tensor.dims[1] !== ROW) throw new Error("vehicle model output missing");
            frames.push({ t: frames.length / fps, boxes: decodeDetections(tensor.data, view) });
        }
        return { frames, view };
    },
};

/** Turns model rows (x1, y1, x2, y2, one score per kind) into boxes, one per vehicle. */
export function decodeDetections(data: ArrayLike<number>, view: VehicleView): VehicleBox[] {
    const { region } = view;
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

/** Yields the region of each sampled frame as packed BGR pixels. */
async function* decodeRegion(path: string, view: VehicleView, fps: number): AsyncGenerator<Uint8Array> {
    const shareW = view.region.w / view.width;
    const shareH = view.region.h / view.height;
    // The default rounding would take a frame up to half a step late.
    const filter = [
        `fps=${fps}:round=up`,
        `crop=iw*${shareW}:ih*${shareH}:(iw-ow)/2:ih-oh`,
        `scale=${INPUT_W}:${INPUT_H}:flags=area`,
        "format=bgr24",
    ].join(",");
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
    const bytes = INPUT_W * INPUT_H * 3;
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
