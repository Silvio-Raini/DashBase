import { type RgbImage, resizeBilinear } from "../plates/image.js";
import { findOcrFile } from "../plates/ocr.js";
import { type OnnxModel, openOnnxModel } from "../plates/onnx.js";
import { TEXT_CLASSES } from "./dictionary.js";

// Fixed by the configuration of en_PP-OCRv5_mobile_rec; see server/ocr/NOTICE.
const MODEL_FILE = "en-ppocrv5-mobile-rec.onnx";
const INPUT_H = 48;
const MIN_INPUT_W = 48;

/** Longer lines are read in parts; wide empty stretches also confuse the recognizer. */
export const MAX_LINE_ASPECT = 40;

export interface TextLine {
    /** One UTF-16 unit per character, so indices match the arrays below. */
    text: string;
    /** Probability of each character. */
    confidence: number[];
}

export function textModelPath(): string | null {
    return findOcrFile(MODEL_FILE);
}

/** Reads single lines of text. Holds a model session until `close`. */
export class TextRecognizer {
    private constructor(private readonly model: OnnxModel) {}

    static async open(): Promise<TextRecognizer | null> {
        const path = textModelPath();
        return path ? new TextRecognizer(await openOnnxModel(path)) : null;
    }

    async read(image: RgbImage): Promise<TextLine> {
        const width = Math.max(MIN_INPUT_W, Math.round((INPUT_H * image.width) / image.height));
        const scaled = resizeBilinear(image, width, INPUT_H);
        const plane = width * INPUT_H;
        const data = new Float32Array(plane * 3);
        for (let i = 0; i < plane; i += 1) {
            // The model expects BGR.
            for (let k = 0; k < 3; k += 1) data[k * plane + i] = scaled.data[i * 3 + (2 - k)]! / 127.5 - 1;
        }
        const output = (await this.model.run("x", { type: "float32", data, dims: [1, 3, INPUT_H, width] }))
            .fetch_name_0;
        if (!output) throw new Error("overlay ocr output missing");
        return decodeTextLine(output.data, output.dims[1]!, output.dims[2]!);
    }

    close(): Promise<void> {
        return this.model.close();
    }
}

export function decodeTextLine(data: ArrayLike<number>, steps: number, classes: number): TextLine {
    if (classes !== TEXT_CLASSES.length) throw new Error("overlay ocr dictionary mismatch");
    const line: TextLine = { text: "", confidence: [] };
    let previous = 0;
    for (let step = 0; step < steps; step += 1) {
        const offset = step * classes;
        let best = 0;
        for (let i = 1; i < classes; i += 1) if (data[offset + i]! > data[offset + best]!) best = i;
        if (best !== 0 && best !== previous) {
            const char = TEXT_CLASSES[best]!;
            line.text += char.length === 1 ? char : "?";
            line.confidence.push(data[offset + best]!);
        }
        previous = best;
    }
    return line;
}
