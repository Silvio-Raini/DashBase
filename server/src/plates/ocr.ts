import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorker, PSM, type Worker } from "tesseract.js";

let workerPromise: Promise<Worker | null> | null = null;

export function ocrDataDir(): string | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
        process.env.DASHBASE_OCR_DIR,
        resolve(here, "../../ocr"),
        resolve(process.cwd(), "ocr"),
        resolve(process.cwd(), "server/ocr"),
    ];
    for (const candidate of candidates) {
        if (candidate && existsSync(resolve(candidate, "eng.traineddata"))) return candidate;
    }
    return null;
}

async function loadWorker(): Promise<Worker | null> {
    const langPath = ocrDataDir();
    if (!langPath) return null;
    workerPromise ??= (async () => {
        const worker = await createWorker("eng", 1, {
            langPath,
            gzip: false,
            cacheMethod: "none",
            logger: () => {},
        });
        await worker.setParameters({
            tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ",
            tessedit_pageseg_mode: PSM.SINGLE_LINE,
        });
        return worker;
    })();
    return workerPromise;
}

export interface OcrResult {
    text: string;
    confidence: number;
}

export async function closePlateOcr(): Promise<void> {
    if (!workerPromise) return;
    const pending = workerPromise;
    workerPromise = null;
    const worker = await pending;
    await worker?.terminate();
}

/** Reads one plate crop. Failures return null; the text never enters logs. */
export async function readPlateCrop(image: Uint8Array): Promise<OcrResult | null> {
    try {
        const worker = await loadWorker();
        if (!worker) return null;
        const { data } = await worker.recognize(Buffer.from(image));
        const text = data.text.replace(/\s+/g, " ").trim();
        if (!text) return null;
        return { text, confidence: Math.max(0, Math.min(1, data.confidence / 100)) };
    } catch {
        return null;
    }
}
