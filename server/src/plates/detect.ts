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

type OrtModule = typeof import("onnxruntime-web/wasm");
type OrtSession = Awaited<ReturnType<OrtModule["InferenceSession"]["create"]>>;

const PLATE_MODEL_FILE = /^yolo26n-plate-640-fp16(?:\.[a-f0-9]{64})?\.onnx$/;

let sessionPromise: Promise<{ ort: OrtModule; session: OrtSession }> | null = null;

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

async function loadSession(): Promise<{ ort: OrtModule; session: OrtSession } | null> {
    const modelPath = plateModelPath();
    if (!modelPath) return null;
    sessionPromise ??= (async () => {
        const ort = await import("onnxruntime-web/wasm");
        // Node has no document URL for the bundled wasm; load it from the package.
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = `${resolve(dirname(fileURLToPath(import.meta.url)), "../../node_modules/onnxruntime-web/dist")}/`;
        const session = await ort.InferenceSession.create(readFileSync(modelPath), {
            executionProviders: ["wasm"],
        });
        return { ort, session };
    })();
    return sessionPromise;
}

/** Finds plate boxes on one RGB frame. Missing model files yield no boxes. */
export async function detectPlates(rgb: Uint8Array, frameW: number, frameH: number): Promise<RawDetection[]> {
    const loaded = await loadSession();
    if (!loaded) return [];
    const { ort, session } = loaded;
    const size = PLATE_INPUT_SIZE;
    const input = new Float32Array(3 * size * size);
    const detections: RawDetection[] = [];
    for (const tile of tileRects(frameW, frameH)) {
        const lb = letterboxRgb(rgb, frameW, frameH, tile, size, input);
        const feeds = { images: new ort.Tensor("float32", input, [1, 3, size, size]) };
        const output = await session.run(feeds);
        const tensor = output.output0;
        if (!tensor) continue;
        collectYolo5Detections(tensor.data as ArrayLike<number>, tensor.dims, lb, tile, PLATE_SCORE_MIN, detections);
    }
    return suppressOverlaps(detections, PLATE_DEDUPE_IOU).filter(
        (box) => box.w >= 16 && box.h >= 8 && box.x + box.w > 0 && box.y + box.h > 0,
    );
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
