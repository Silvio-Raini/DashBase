import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { bandModelPath } from "./band-ocr.js";
import { detectPlates } from "./detect.js";
import { mergeTracks } from "./merge.js";
import { ocrModelPath } from "./ocr.js";
import { assertRegionIndex } from "./regions/lookup.js";
import { type RecognizedTrack, readTrack, recognizeTrack } from "./recognize.js";
import { type PlateTrack, PlateTracker } from "./track.js";
import type { AutomaticPlateReading, PlateReader } from "./types.js";

const execFileAsync = promisify(execFile);
const SAMPLE_FPS = 2;

/** Fails when the files the reader needs beside the detector are missing. */
export function assertPlateReaderFiles(): void {
    if (!ocrModelPath() || !bandModelPath()) throw new Error("plate ocr model missing");
    assertRegionIndex();
}

export const localPlateReader: PlateReader = {
    readOriginal,
};

/**
 * Samples the original recording, tracks every plate and reads only the best
 * crops of each track. Missing ffmpeg or model files yield an empty list.
 */
export async function readOriginal(input: {
    path: string;
    durationSec: number | null;
    width: number | null;
    height: number | null;
}): Promise<AutomaticPlateReading[]> {
    const size = await frameSize(input);
    if (!size || !ocrModelPath()) return [];
    try {
        const tracker = new PlateTracker();
        for await (const frame of sampleRgbFrames(input.path, size.width, size.height)) {
            const boxes = await detectPlates(frame.rgb, size.width, size.height);
            tracker.update(frame.t, { data: frame.rgb, ...size }, boxes);
        }
        return await readTracks(tracker.finish());
    } catch (err) {
        if (isMissing(err)) return [];
        throw new Error("plate read failed");
    }
}

export async function readTracks(tracks: readonly PlateTrack[]): Promise<AutomaticPlateReading[]> {
    const recognized: RecognizedTrack[] = [];
    const splits = new Map<string, number>();
    for (const track of tracks) {
        const result = await recognizeTrack(track, await readTrack(track), splits);
        if (result) recognized.push(result);
    }
    return mergeTracks(recognized);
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
    const child = spawn(
        "ffmpeg",
        [
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-vf",
            // The default rounding takes a frame up to a quarter second late,
            // which would put the stored boxes ahead of the plate.
            `fps=${SAMPLE_FPS}:round=up`,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
    );
    const frameBytes = width * height * 3;
    const frame = new Uint8Array(frameBytes);
    let filled = 0;
    let index = 0;
    const stdout = child.stdout;
    if (!stdout) throw new Error("plate read failed");
    const closed = new Promise<number>((resolve) => {
        child.on("close", (code) => resolve(code ?? 1));
    });
    try {
        await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
        });
        for await (const chunk of stdout as AsyncIterable<Buffer>) {
            let offset = 0;
            while (offset < chunk.byteLength) {
                const take = Math.min(frameBytes - filled, chunk.byteLength - offset);
                frame.set(chunk.subarray(offset, offset + take), filled);
                filled += take;
                offset += take;
                if (filled < frameBytes) continue;
                yield { t: index / SAMPLE_FPS, rgb: frame };
                index += 1;
                filled = 0;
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
