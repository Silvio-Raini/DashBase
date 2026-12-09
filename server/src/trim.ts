import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Deps } from "./deps.js";

/** Copies the chosen time range without re-encoding. A missing ffmpeg fails the cut. */
export async function streamCopyRange(
    deps: Deps,
    sourceKey: string,
    targetKey: string,
    startSec: number,
    endSec: number,
): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "dashbase-cut-"));
    const input = join(dir, "in.mp4");
    const output = join(dir, "out.mp4");
    try {
        const opened = await deps.storage.open(sourceKey);
        await pipeline(Readable.fromWeb(opened.body as import("node:stream/web").ReadableStream), createWriteStream(input));
        await runFfmpeg([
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
        ]);
        const body = new Uint8Array(await readFile(output));
        if (body.byteLength === 0) throw new Error("stream_copy_failed");
        await deps.storage.put(targetKey, body, "video/mp4");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

function runFfmpeg(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        execFile("ffmpeg", args, { timeout: 10 * 60 * 1000 }, (err) => {
            if (!err) {
                resolve();
                return;
            }
            const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
            reject(new Error(missing ? "ffmpeg_missing" : "stream_copy_failed"));
        });
    });
}
