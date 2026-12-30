import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rgbCropToBmp } from "./bmp.js";
import { detectPlates } from "./detect.js";
import { parsePlateText } from "./format.js";
import { mergePlateHits, type FramePlateHit } from "./merge.js";
import { readPlateCrop } from "./ocr.js";
import type { AutomaticPlateReading, PlateReader } from "./types.js";

const execFileAsync = promisify(execFile);
const SAMPLE_FPS = 2;

export const localPlateReader: PlateReader = {
    readOriginal,
};

/**
 * Samples the original recording, finds every plate box and reads each one
 * separately. Missing ffmpeg, model or OCR data yields an empty list.
 */
export async function readOriginal(input: {
    path: string;
    durationSec: number | null;
    width: number | null;
    height: number | null;
}): Promise<AutomaticPlateReading[]> {
    const size = await frameSize(input);
    if (!size) return [];
    const hits: FramePlateHit[] = [];
    try {
        for await (const frame of sampleRgbFrames(input.path, size.width, size.height)) {
            const boxes = await detectPlates(frame.rgb, size.width, size.height);
            for (const box of boxes) {
                // Drop the dark rim the detector often includes; OCR needs the glyphs.
                const insetX = box.w * 0.04;
                const insetY = box.h * 0.08;
                const crop = rgbCropToBmp(
                    frame.rgb,
                    size.width,
                    size.height,
                    box.x + insetX,
                    box.y + insetY,
                    box.w - insetX * 2,
                    box.h - insetY * 2,
                );
                const ocr = await readPlateCrop(crop);
                if (!ocr) continue;
                const parsed = parsePlateText(ocr.text);
                if (!parsed) continue;
                hits.push({
                    t: frame.t,
                    number: parsed.number,
                    country: parsed.country,
                    city: parsed.city,
                    confidence: Math.max(0, Math.min(1, (box.score + (ocr.confidence > 0 ? ocr.confidence : 0.7)) / 2)),
                    boxX: box.x,
                    boxY: box.y,
                    boxW: box.w,
                    boxH: box.h,
                });
            }
        }
    } catch (err) {
        if (isMissing(err)) return [];
        throw new Error("plate read failed");
    }
    return mergePlateHits(hits);
}

async function frameSize(input: {
    path: string;
    width: number | null;
    height: number | null;
}): Promise<{ width: number; height: number } | null> {
    if (input.width && input.height && input.width > 0 && input.height > 0) {
        return { width: input.width, height: input.height };
    }
    try {
        const { stdout } = await execFileAsync(
            "ffprobe",
            [
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=p=0",
                input.path,
            ],
            { timeout: 30_000 },
        );
        const [widthRaw, heightRaw] = stdout.trim().split(",");
        const width = Number(widthRaw);
        const height = Number(heightRaw);
        if (!(width > 0) || !(height > 0)) return null;
        return { width, height };
    } catch (err) {
        if (isMissing(err)) return null;
        return null;
    }
}

async function* sampleRgbFrames(
    path: string,
    width: number,
    height: number,
): AsyncGenerator<{ t: number; rgb: Uint8Array }> {
    const { spawn } = await import("node:child_process");
    const child = spawn(
        "ffmpeg",
        [
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-vf",
            `fps=${SAMPLE_FPS}`,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
    );
    const frameBytes = width * height * 3;
    let pending = Buffer.alloc(0);
    let index = 0;
    const stdout = child.stdout;
    if (!stdout) throw new Error("plate read failed");
    const closed = new Promise<number>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
    });
    try {
        for await (const chunk of stdout) {
            pending = Buffer.concat([pending, chunk as Buffer]);
            while (pending.byteLength >= frameBytes) {
                const rgb = Uint8Array.from(pending.subarray(0, frameBytes));
                pending = pending.subarray(frameBytes);
                yield { t: index / SAMPLE_FPS, rgb };
                index += 1;
            }
        }
        const code = await closed;
        if (code !== 0 && index === 0) throw new Error("plate read failed");
    } finally {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    }
}

function isMissing(err: unknown): boolean {
    return typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "ENOENT";
}
