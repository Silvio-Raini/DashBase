import { existsSync, readFileSync } from "node:fs";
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

let sessionPromise: Promise<{ ort: OrtModule; session: OrtSession }> | null = null;

export function plateModelPath(): string | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
        process.env.DASHBASE_PLATE_MODEL,
        resolve(here, "../../../public/models/plate/yolo26n-plate-640-fp16.onnx"),
        resolve(here, "../../../web/models/plate/yolo26n-plate-640-fp16.onnx"),
        process.env.DASHBASE_STATIC_DIR
            ? resolve(process.env.DASHBASE_STATIC_DIR, "models/plate/yolo26n-plate-640-fp16.onnx")
            : null,
        resolve(process.cwd(), "public/models/plate/yolo26n-plate-640-fp16.onnx"),
        resolve(process.cwd(), "../public/models/plate/yolo26n-plate-640-fp16.onnx"),
    ];
    for (const candidate of candidates) {
        if (candidate && existsSync(candidate)) return candidate;
    }
    return null;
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
