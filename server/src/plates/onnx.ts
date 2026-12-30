import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { fileURLToPath } from "node:url";

type OrtModule = typeof import("onnxruntime-web/wasm");
type OrtSession = Awaited<ReturnType<OrtModule["InferenceSession"]["create"]>>;

export interface ModelInput {
    type: "float32" | "uint8";
    data: Float32Array | Uint8Array;
    dims: readonly number[];
}

export interface ModelOutput {
    data: ArrayLike<number>;
    dims: readonly number[];
}

export interface OnnxModel {
    run(name: string, input: ModelInput): Promise<Record<string, ModelOutput>>;
    close(): Promise<void>;
}

/** The WASM runtime also works on the musl-based production image. */
export async function openOnnxModel(path: string): Promise<OnnxModel> {
    const ort = await import("onnxruntime-web/wasm");
    // Node has no document URL for the bundled wasm; load it from the package.
    ort.env.wasm.numThreads = Math.max(1, Math.min(2, availableParallelism() - 1));
    ort.env.wasm.wasmPaths = `${resolve(dirname(fileURLToPath(import.meta.url)), "../../node_modules/onnxruntime-web/dist")}/`;
    const session: OrtSession = await ort.InferenceSession.create(readFileSync(path), {
        executionProviders: ["wasm"],
        logSeverityLevel: 3,
    });
    return {
        async run(name, input) {
            // Inference holds the thread the API shares with the worker.
            await yieldToEventLoop();
            const tensor =
                input.type === "uint8"
                    ? new ort.Tensor("uint8", input.data as Uint8Array, input.dims)
                    : new ort.Tensor("float32", input.data as Float32Array, input.dims);
            const output = await session.run({ [name]: tensor });
            const result: Record<string, ModelOutput> = {};
            for (const [key, value] of Object.entries(output)) {
                result[key] = { data: value.data as ArrayLike<number>, dims: value.dims };
            }
            return result;
        },
        close: () => session.release(),
    };
}
