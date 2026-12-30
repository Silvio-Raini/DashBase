import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { FOLLOW_FPS, type FollowFrame, followSize } from "./follow.js";

const SAMPLE_FPS = 2;
const FOLLOW_PER_SAMPLE = FOLLOW_FPS / SAMPLE_FPS;

/** A gray frame, with the full color frame at the times the detector samples. */
export interface DecodedFrame {
    t: number;
    gray: FollowFrame | null;
    /** Valid until the next frame is requested. */
    rgb: Uint8Array | null;
}

interface FrameQueue {
    stream: Readable;
    frames: Uint8Array[];
    spare: Uint8Array[];
    isEnded: boolean;
}

/**
 * Decodes a recording once into color frames for the detector and smaller
 * gray frames for following plates between them.
 */
export async function* decodeFrames(path: string, width: number, height: number): AsyncGenerator<DecodedFrame> {
    // The default rounding takes a frame up to a quarter second late,
    // which would put the stored boxes ahead of the plate.
    const size = followSize(width, height);
    const child = spawn(
        "ffmpeg",
        [
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-filter_complex",
            `[0:v:0]split=2[a][b];[a]fps=${SAMPLE_FPS}:round=up,format=rgb24[color];` +
                `[b]fps=${FOLLOW_FPS}:round=up,scale=${size.width}:${size.height}:flags=bilinear,format=gray[gray]`,
            ...["-map", "[color]", "-f", "rawvideo", "pipe:1"],
            ...["-map", "[gray]", "-f", "rawvideo", "pipe:3"],
        ],
        { stdio: ["ignore", "pipe", "ignore", "pipe"] },
    );
    const closed = new Promise<number>((resolve) => {
        child.on("close", (code) => resolve(code ?? 1));
    });
    const queues: FrameQueue[] = [];
    let wake: (() => void) | null = null;
    const notify = () => {
        wake?.();
        wake = null;
    };
    const open = (stream: Readable | null | undefined, bytes: number): FrameQueue => {
        if (!stream) throw new Error("plate read failed");
        const queue: FrameQueue = { stream, frames: [], spare: [], isEnded: false };
        let frame: Uint8Array = new Uint8Array(bytes);
        let filled = 0;
        stream.on("data", (chunk: Buffer) => {
            let offset = 0;
            while (offset < chunk.byteLength) {
                const taken = Math.min(bytes - filled, chunk.byteLength - offset);
                frame.set(chunk.subarray(offset, offset + taken), filled);
                filled += taken;
                offset += taken;
                if (filled < bytes) continue;
                queue.frames.push(frame);
                frame = queue.spare.pop() ?? new Uint8Array(bytes);
                filled = 0;
            }
            notify();
        });
        const end = () => {
            queue.isEnded = true;
            notify();
        };
        stream.on("end", end);
        stream.on("close", end);
        stream.on("error", end);
        queues.push(queue);
        return queue;
    };
    // ffmpeg blocks as soon as either pipe is full, so both run or rest together.
    const take = async (queue: FrameQueue): Promise<Uint8Array | null> => {
        while (queue.frames.length === 0 && !queue.isEnded) {
            for (const each of queues) each.stream.resume();
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
        for (const each of queues) each.stream.pause();
        return queue.frames.shift() ?? null;
    };

    try {
        await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
        });
        const color = open(child.stdout, width * height * 3);
        const gray = open(child.stdio[3] as Readable | null, size.width * size.height);
        let count = 0;
        for (let index = 0; ; index += 1) {
            const rgb = index % FOLLOW_PER_SAMPLE === 0 ? await take(color) : null;
            const pixels = await take(gray);
            if (!rgb && !pixels) {
                if (color.frames.length === 0 && color.isEnded) break;
                continue;
            }
            if (rgb) count += 1;
            const t = index / FOLLOW_FPS;
            yield { t, gray: pixels ? { t, data: pixels, ...size } : null, rgb };
            if (rgb) color.spare.push(rgb);
        }
        for (const each of queues) each.stream.resume();
        const code = await closed;
        if (code !== 0 && count === 0) throw new Error("plate read failed");
    } finally {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
        for (const each of queues) each.stream.destroy();
    }
}
