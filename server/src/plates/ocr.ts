import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL_COUNTRIES } from "./countries.js";
import { type RgbImage, resizeBilinear } from "./image.js";
import { type OnnxModel, openOnnxModel } from "./onnx.js";

// Fixed by the configuration of cct-s-v2-global-model; see server/ocr/NOTICE.
const MODEL_FILE = "cct-s-v2-global.onnx";
const INPUT_W = 128;
const INPUT_H = 64;
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_";
const SLOTS = 10;
const PAD = ALPHABET.indexOf("_");

export interface OcrResult {
    text: string;
    /** Probability of each character in `text`. */
    charConfidences: number[];
    /** Probability of the weakest character. */
    confidence: number;
    /** ISO 3166-1 alpha-2 from the model's country head; null for unknown. */
    countryCode: string | null;
    countryConfidence: number;
    /** Probability per entry of MODEL_COUNTRIES, unknown last. */
    countryScores: Float32Array;
}

let modelPromise: Promise<OnnxModel> | null = null;

export function ocrModelPath(): string | null {
    return findOcrFile(MODEL_FILE);
}

/** Locates a model shipped in `server/ocr`. */
export function findOcrFile(file: string): string | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
        process.env.DASHBASE_OCR_DIR,
        resolve(here, "../../ocr"),
        resolve(process.cwd(), "ocr"),
        resolve(process.cwd(), "server/ocr"),
    ];
    for (const candidate of candidates) {
        if (candidate && existsSync(resolve(candidate, file))) return resolve(candidate, file);
    }
    return null;
}

export async function closePlateOcr(): Promise<void> {
    const pending = modelPromise;
    modelPromise = null;
    if (pending) await (await pending).close();
}

/**
 * Reads one plate crop. The model expects the whole detector box, blue band
 * included. Null without a model or when the crop holds no text.
 */
export async function readPlateCrop(image: RgbImage): Promise<OcrResult | null> {
    const path = ocrModelPath();
    if (!path) return null;
    modelPromise ??= openOnnxModel(path);
    const model = await modelPromise;
    const input = resizeBilinear(image, INPUT_W, INPUT_H);
    const output = await model.run("input", { type: "uint8", data: input.data, dims: [1, INPUT_H, INPUT_W, 3] });
    if (!output.plate || !output.region) throw new Error("plate ocr output missing");
    return decodeOcr(output.plate.data, output.region.data);
}

export function decodeOcr(plate: ArrayLike<number>, region: ArrayLike<number>): OcrResult | null {
    let text = "";
    const charConfidences: number[] = [];
    for (let slot = 0; slot < SLOTS; slot += 1) {
        const offset = slot * ALPHABET.length;
        let best = 0;
        for (let i = 1; i < ALPHABET.length; i += 1) {
            if (plate[offset + i]! > plate[offset + best]!) best = i;
        }
        if (best === PAD) break;
        text += ALPHABET[best];
        charConfidences.push(plate[offset + best]!);
    }
    if (!text) return null;
    const countryScores = Float32Array.from(region);
    let top = 0;
    for (let i = 1; i < countryScores.length; i += 1) if (countryScores[i]! > countryScores[top]!) top = i;
    return {
        text,
        charConfidences,
        confidence: Math.min(...charConfidences),
        countryCode: MODEL_COUNTRIES[top] ?? null,
        countryConfidence: countryScores[top] ?? 0,
        countryScores,
    };
}
