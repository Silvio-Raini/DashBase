import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    collectYolo5Detections,
    letterboxRgb,
    PLATE_DEDUPE_IOU,
    PLATE_INPUT_SIZE,
    PLATE_SCORE_MIN,
    type RawDetection,
    suppressOverlaps,
    tileRects,
} from "./geometry.js";
import { type OnnxModel, openOnnxModel } from "./onnx.js";

const PLATE_MODEL_FILE = /^yolo26n-plate-640-fp16(?:\.[a-f0-9]{64})?\.onnx$/;

let modelPromise: Promise<OnnxModel> | null = null;

export function plateModelPath(): string | null {
    const explicit = process.env.DASHBASE_PLATE_MODEL;
    if (explicit) return readableFile(explicit);
    const staticDir = process.env.DASHBASE_STATIC_DIR?.trim();
    // Production serves the Vite build, which keeps only the hashed model name.
    if (staticDir) return findPlateModelInDir(resolve(staticDir, "models/plate"));
    const here = dirname(fileURLToPath(import.meta.url));
    const directories = [
        resolve(here, "../../../public/models/plate"),
        resolve(here, "../../../web/models/plate"),
        resolve(process.cwd(), "public/models/plate"),
        resolve(process.cwd(), "../public/models/plate"),
        resolve(process.cwd(), "web/models/plate"),
    ];
    for (const directory of directories) {
        const found = findPlateModelInDir(directory);
        if (found) return found;
    }
    return null;
}

/** Fails when the worker cannot read a plate model from the files it will load. */
export function assertReadablePlateModel(): string {
    const path = plateModelPath();
    if (!path) throw new Error("plate model missing");
    const bytes = readFileSync(path);
    if (bytes.byteLength === 0) throw new Error("plate model missing");
    return path;
}

/** Finds plate boxes on one RGB frame. Missing model files yield no boxes. */
export async function detectPlates(rgb: Uint8Array, frameW: number, frameH: number): Promise<RawDetection[]> {
    const modelPath = plateModelPath();
    if (!modelPath) return [];
    modelPromise ??= openOnnxModel(modelPath);
    const model = await modelPromise;
    const size = PLATE_INPUT_SIZE;
    const input = new Float32Array(3 * size * size);
    const detections: RawDetection[] = [];
    for (const tile of tileRects(frameW, frameH)) {
        const lb = letterboxRgb(rgb, frameW, frameH, tile, size, input);
        const output = await model.run("images", { type: "float32", data: input, dims: [1, 3, size, size] });
        const tensor = output.output0;
        if (!tensor) continue;
        collectYolo5Detections(tensor.data, tensor.dims, lb, tile, PLATE_SCORE_MIN, detections);
    }
    return suppressOverlaps(detections, PLATE_DEDUPE_IOU)
        .map((box) => clampToFrame(box, frameW, frameH))
        .filter((box) => box.w >= 16 && box.h >= 8);
}

export async function closePlateDetector(): Promise<void> {
    const pending = modelPromise;
    modelPromise = null;
    if (pending) await (await pending).close();
}

function clampToFrame(box: RawDetection, frameW: number, frameH: number): RawDetection {
    const x = Math.max(0, box.x);
    const y = Math.max(0, box.y);
    return {
        x,
        y,
        w: Math.min(frameW, box.x + box.w) - x,
        h: Math.min(frameH, box.y + box.h) - y,
        score: box.score,
    };
}

function findPlateModelInDir(directory: string): string | null {
    if (!existsSync(directory)) return null;
    const names = readdirSync(directory)
        .filter((name) => PLATE_MODEL_FILE.test(name))
        .sort((a, b) => Number(b === "yolo26n-plate-640-fp16.onnx") - Number(a === "yolo26n-plate-640-fp16.onnx"));
    for (const name of names) {
        const path = readableFile(resolve(directory, name));
        if (path) return path;
    }
    return null;
}

function readableFile(path: string): string | null {
    try {
        const stat = statSync(path);
        if (!stat.isFile() || stat.size <= 0) return null;
        return path;
    } catch {
        return null;
    }
}
