import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Deps } from "./deps.js";
import { type BlurBox, blurFilterGraph } from "./render.js";

/** Copies the chosen time range without re-encoding. A missing ffmpeg fails the cut. */
export async function streamCopyRange(
    deps: Deps,
    sourceKey: string,
    targetKey: string,
    startSec: number,
    endSec: number,
): Promise<void> {
    await withLocalCopy(deps, sourceKey, targetKey, (input, output) =>
        runFfmpeg(
            [
                "-y",
                "-i",
                input,
                "-ss",
                startSec.toFixed(3),
                "-to",
                endSec.toFixed(3),
                "-c",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                output,
            ],
            10 * 60 * 1000,
            "stream_copy_failed",
        ),
    );
}

/** Re-encodes the range with the boxes hidden. Audio is copied unchanged. */
export async function renderBlurredRange(
    deps: Deps,
    sourceKey: string,
    targetKey: string,
    startSec: number,
    endSec: number | null,
    boxes: readonly BlurBox[],
): Promise<void> {
    const graph = blurFilterGraph(boxes, startSec);
    await withLocalCopy(deps, sourceKey, targetKey, (input, output) => {
        const args = ["-y", "-ss", startSec.toFixed(3), "-i", input];
        if (endSec != null) args.push("-t", (endSec - startSec).toFixed(3));
        if (graph) args.push("-filter_complex", graph, "-map", "[vout]");
        else args.push("-map", "0:v:0");
        args.push(
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            output,
        );
        return runFfmpeg(args, 60 * 60 * 1000, "render_failed");
    });
}

/**
 * Encodes a lighter H.264 copy on the original's timeline. Keyframes every
 * 2 s keep seeking short; faststart lets playback begin before the tail loads.
 */
export async function renderPlaybackCopy(
    deps: Deps,
    sourceKey: string,
    targetKey: string,
    maxHeight: number,
    maxrateKbps: number,
): Promise<void> {
    await withLocalCopy(deps, sourceKey, targetKey, (input, output) =>
        runFfmpeg(
            [
                "-y",
                "-i",
                input,
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
                "-vf",
                `scale=-2:'min(ih,${maxHeight})'`,
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "23",
                "-maxrate",
                `${maxrateKbps}k`,
                "-bufsize",
                `${maxrateKbps * 2}k`,
                "-force_key_frames",
                "expr:gte(t,n_forced*2)",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
                output,
            ],
            60 * 60 * 1000,
            "playback_failed",
        ),
    );
}

async function withLocalCopy(
    deps: Deps,
    sourceKey: string,
    targetKey: string,
    run: (input: string, output: string) => Promise<void>,
): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "dashbase-cut-"));
    const input = join(dir, "in.mp4");
    const output = join(dir, "out.mp4");
    try {
        const opened = await deps.storage.open(sourceKey);
        await pipeline(
            Readable.fromWeb(opened.body as import("node:stream/web").ReadableStream),
            createWriteStream(input),
        );
        await run(input, output);
        const body = new Uint8Array(await readFile(output));
        if (body.byteLength === 0) throw new Error("stream_copy_failed");
        await deps.storage.put(targetKey, body, "video/mp4");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

function runFfmpeg(args: string[], timeoutMs: number, failure: string): Promise<void> {
    return new Promise((resolve, reject) => {
        execFile("ffmpeg", args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err) => {
            if (!err) {
                resolve();
                return;
            }
            const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
            reject(new Error(missing ? "ffmpeg_missing" : failure));
        });
    });
}
