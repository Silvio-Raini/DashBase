import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ModelInput, type ModelOutput, type OnnxModel, openOnnxModel } from "../plates/onnx.js";

/** Files in server/models/analysis/; their sources and licenses are in NOTICE there. */
export const MODEL_FILES = {
    road: "rtmdet-tiny-road.onnx",
    signs: "traffic-signs.onnx",
    lanes: "lanes.onnx",
    lightState: "traffic-light-state.onnx",
    vehicleType: "vehicle-type.onnx",
    vehicleView: "vehicle-view.onnx",
} as const;

export type ModelName = keyof typeof MODEL_FILES;

const open = new Map<ModelName, Promise<OnnxModel>>();

export function analysisModelPath(name: ModelName): string | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
        resolve(here, "../../models"),
        resolve(process.cwd(), "models"),
        resolve(process.cwd(), "server/models"),
    ];
    for (const candidate of candidates) {
        const path = resolve(candidate, "analysis", MODEL_FILES[name]);
        if (existsSync(path)) return path;
    }
    return null;
}

export function assertAnalysisModels(): void {
    for (const name of Object.keys(MODEL_FILES) as ModelName[]) {
        if (!analysisModelPath(name)) throw new Error(`analysis model missing: ${MODEL_FILES[name]}`);
    }
}

export async function runModel(
    name: ModelName,
    inputName: string,
    input: ModelInput,
): Promise<Record<string, ModelOutput>> {
    let pending = open.get(name);
    if (!pending) {
        const path = analysisModelPath(name);
        if (!path) throw new Error(`analysis model missing: ${MODEL_FILES[name]}`);
        pending = openOnnxModel(path).catch((err: unknown) => {
            open.delete(name);
            throw err;
        });
        open.set(name, pending);
    }
    return (await pending).run(inputName, input);
}

export function outputOf(output: Record<string, ModelOutput>, key: string): ModelOutput {
    const tensor = output[key];
    if (!tensor) throw new Error(`analysis model output missing: ${key}`);
    return tensor;
}

export async function closeAnalysisModels(): Promise<void> {
    const pending = [...open.values()];
    open.clear();
    for (const model of pending) await (await model).close();
}
