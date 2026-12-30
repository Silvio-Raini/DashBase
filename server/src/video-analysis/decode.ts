import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { RgbImage } from "./image.js";

const execFileAsync = promisify(execFile);

/** Frame rate of the first video stream, or null when the file does not tell. */
export async function probeFrameRate(path: string): Promise<number | null> {
    try {
        const { stdout } = await execFileAsync(
            "ffprobe",
            [
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=avg_frame_rate,r_frame_rate",
                "-of",
                "json",
                path,
            ],
            { timeout: 60_000 },
        );
        const parsed = JSON.parse(stdout) as { streams?: { avg_frame_rate?: string; r_frame_rate?: string }[] };
        const stream = parsed.streams?.[0];
        for (const rate of [stream?.avg_frame_rate, stream?.r_frame_rate]) {
            const [num, den] = (rate ?? "").split("/").map(Number);
            const fps = num! / den!;
            if (Number.isFinite(fps) && fps >= 1 && fps <= 240) return Math.round(fps * 1000) / 1000;
        }
    } catch {
        // The caller falls back to its sampling rate.
    }
    return null;
}

/** Part of a recording: from `startSec` on, only `rows` of the scaled frame. */
export interface DecodePart {
    startSec: number;
    rows: { top: number; height: number };
}

/** Yields frames `1 / fps` seconds apart: whole ones from the beginning, or only `part`. */
export async function* decodeFrames(
    path: string,
    width: number,
    height: number,
    fps: number,
    maxFrames: number,
    part?: DecodePart,
): AsyncGenerator<RgbImage> {
    // The default rounding would take a frame up to half a step late.
    const crop = part ? `,crop=${width}:${part.rows.height}:0:${part.rows.top}` : "";
    const filter = `fps=${fps}:round=up,scale=${width}:${height}:flags=area,format=rgb24${crop}`;
    const child = spawn(
        "ffmpeg",
        [
            "-hide_banner",
            "-loglevel",
            "error",
            ...(part && part.startSec > 0 ? ["-ss", part.startSec.toFixed(3)] : []),
            "-i",
            path,
            "-map",
            "0:v:0",
            "-vf",
            filter,
            "-frames:v",
            String(maxFrames),
            "-f",
            "rawvideo",
            "pipe:1",
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
    );
    const closed = new Promise<number>((done) => {
        child.on("close", (code) => done(code ?? 1));
        child.on("error", () => done(1));
    });
    const rows = part ? part.rows.height : height;
    const bytes = width * rows * 3;
    let data = new Uint8Array(bytes);
    let filled = 0;
    let count = 0;
    try {
        for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
            let offset = 0;
            while (offset < chunk.byteLength) {
                const taken = Math.min(bytes - filled, chunk.byteLength - offset);
                data.set(chunk.subarray(offset, offset + taken), filled);
                filled += taken;
                offset += taken;
                if (filled < bytes) continue;
                count += 1;
                yield { data, width, height: rows };
                data = new Uint8Array(bytes);
                filled = 0;
            }
        }
        if ((await closed) !== 0 && count === 0) throw new Error("video decode failed");
    } finally {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
        child.stdout.destroy();
    }
}
