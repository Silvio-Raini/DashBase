import { type RgbImage, resizeBilinear } from "./image.js";
import { findOcrFile } from "./ocr.js";
import { type OnnxModel, openOnnxModel } from "./onnx.js";

// Fixed by the configuration of en_PP-OCRv5_mobile_rec; see server/ocr/NOTICE.
const MODEL_FILE = "en-ppocrv5-mobile-rec.onnx";
const INPUT_H = 48;
const MIN_INPUT_W = 48;
const MAX_INPUT_W = 320;
/** Class 0 is the CTC blank; later classes are punctuation and symbols. */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export interface BandCode {
    text: string;
    /** Probability of the weakest character. */
    confidence: number;
}

let modelPromise: Promise<OnnxModel> | null = null;

export function bandModelPath(): string | null {
    return findOcrFile(MODEL_FILE);
}

/**
 * Reads the short code in a blue band. The plate model cannot read one or two
 * isolated characters, so this uses a general text recognizer.
 */
export async function readBandText(image: RgbImage): Promise<BandCode | null> {
    const path = bandModelPath();
    if (!path) return null;
    modelPromise ??= openOnnxModel(path);
    const model = await modelPromise;
    const width = Math.max(MIN_INPUT_W, Math.min(MAX_INPUT_W, Math.round((INPUT_H * image.width) / image.height)));
    const scaled = resizeBilinear(image, width, INPUT_H);
    const plane = width * INPUT_H;
    const data = new Float32Array(plane * 3);
    for (let i = 0; i < plane; i += 1) {
        // The model expects BGR.
        for (let k = 0; k < 3; k += 1) data[k * plane + i] = scaled.data[i * 3 + (2 - k)]! / 127.5 - 1;
    }
    const output = (await model.run("x", { type: "float32", data, dims: [1, 3, INPUT_H, width] })).fetch_name_0;
    if (!output) throw new Error("band ocr output missing");
    return decodeBandText(output.data, output.dims[1]!, output.dims[2]!);
}

export function decodeBandText(data: ArrayLike<number>, steps: number, classes: number): BandCode | null {
    let text = "";
    let confidence = 1;
    let previous = 0;
    for (let step = 0; step < steps; step += 1) {
        const offset = step * classes;
        let best = 0;
        for (let i = 1; i < classes; i += 1) if (data[offset + i]! > data[offset + best]!) best = i;
        if (best !== 0 && best !== previous) {
            const char = ALPHABET[best - 1];
            if (char) {
                text += char.toUpperCase();
                confidence = Math.min(confidence, data[offset + best]!);
            }
        }
        previous = best;
    }
    return text ? { text, confidence } : null;
}

export async function closeBandOcr(): Promise<void> {
    const pending = modelPromise;
    modelPromise = null;
    if (pending) await (await pending).close();
}
