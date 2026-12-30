import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { Rect, RgbImage } from "../plates/image.js";

const execFileAsync = promisify(execFile);

/** Overlay text stays legible at this size, and 4K frames cost less to search. */
const MAX_SIDE = 1920;
const FRAME_TIMEOUT_MS = 30_000;
const SCALE = `scale=w='min(iw,${MAX_SIDE})':h='min(ih,${MAX_SIDE})':force_original_aspect_ratio=decrease:flags=area`;

function crop(region: Rect): string {
    return `crop=${region.w}:${region.h}:${region.x}:${region.y}:exact=1`;
}

/** Decodes the frame shown at `atSec`. Null when there is no frame at that time. */
export async function frameAt(path: string, atSec: number): Promise<RgbImage | null> {
    const { stdout } = await execFileAsync(
        "ffmpeg",
        [
            ...["-hide_banner", "-loglevel", "error", "-nostdin"],
            ...["-ss", atSec.toFixed(3), "-i", path],
            ...["-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn"],
            ...["-vf", `${SCALE},format=rgb24`],
            // PPM carries the size after ffmpeg applied the rotation.
            ...["-c:v", "ppm", "-f", "image2pipe", "pipe:1"],
        ],
        { timeout: FRAME_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "buffer" },
    );
    return parsePpm(stdout);
}

export function parsePpm(bytes: Uint8Array): RgbImage | null {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 32));
    const match = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(head);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    const start = match[0].length;
    const end = start + width * height * 3;
    if (width <= 0 || height <= 0 || bytes.byteLength < end) return null;
    return { data: bytes.subarray(start, end), width, height };
}

/**
 * Decodes `region` of the scaled frame once per `stepSec` in a single pass.
 * Stops quietly when ffmpeg ends early; the caller judges what it got.
 */
export async function* regionFrames(
    path: string,
    region: Rect,
    stepSec: number,
    limit: number,
    deadline: number,
): AsyncGenerator<{ t: number; image: RgbImage }> {
    const child = spawn(
        "ffmpeg",
        [
            ...["-hide_banner", "-loglevel", "error", "-nostdin", "-i", path],
            ...["-map", "0:v:0", "-frames:v", String(limit), "-an", "-sn", "-dn"],
            // round=up keeps each output at or before its timestamp.
            ...["-vf", `fps=fps=1/${stepSec}:start_time=0:round=up,${SCALE},format=rgb24,${crop(region)}`],
            ...["-f", "rawvideo", "pipe:1"],
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
    );
    const stop = () => {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    };
    const timer = setTimeout(stop, Math.max(0, deadline - Date.now()));
    try {
        await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
        });
        const size = region.w * region.h * 3;
        let buffer = new Uint8Array(size);
        let filled = 0;
        let index = 0;
        for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
            let offset = 0;
            while (offset < chunk.byteLength) {
                const taken = Math.min(size - filled, chunk.byteLength - offset);
                buffer.set(chunk.subarray(offset, offset + taken), filled);
                filled += taken;
                offset += taken;
                if (filled < size) continue;
                yield {
                    t: Math.round(index * stepSec * 1000) / 1000,
                    image: { data: buffer, width: region.w, height: region.h },
                };
                index += 1;
                buffer = new Uint8Array(size);
                filled = 0;
            }
        }
    } finally {
        clearTimeout(timer);
        stop();
    }
}
