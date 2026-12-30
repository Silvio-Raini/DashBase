import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type DecodedFrame, decodeFrames } from "./decode.js";
import { FOLLOW_FPS } from "./follow.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

describe("decodeFrames", () => {
    let dir: string;
    let clip: string;

    beforeAll(async () => {
        dir = await mkdtemp(path.join(tmpdir(), "dashbase-decode-"));
        clip = path.join(dir, "ramp.mp4");
        // Brightness rises with every frame, so it tells which frame was taken.
        execFileSync("ffmpeg", [
            ...["-v", "error", "-f", "lavfi", "-i", "color=black:s=64x48:r=25:d=3"],
            ...["-vf", "geq=lum='20+N*3':cb=128:cr=128", "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", clip],
        ]);
    });

    afterAll(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it("pairs each sampled color frame with the gray frame of the same time", async () => {
        const frames: DecodedFrame[] = [];
        for await (const frame of decodeFrames(clip, 64, 48)) {
            frames.push({ ...frame, rgb: frame.rgb?.slice() ?? null });
        }
        expect(frames.length).toBeGreaterThanOrEqual(3 * FOLLOW_FPS - 1);
        expect(frames.every((frame, i) => frame.gray?.t === i / FOLLOW_FPS && frame.gray.data.length === 64 * 48)).toBe(
            true,
        );
        const sampled = frames.filter((frame) => frame.rgb);
        expect(sampled.map((frame) => frame.t)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
        for (const frame of sampled) {
            const expected = ((20 + Math.floor(frame.t * 25) * 3 - 16) * 255) / 219;
            expect(Math.abs(frame.rgb![0]! - expected), `color at ${frame.t}`).toBeLessThan(3);
            expect(Math.abs(frame.gray!.data[0]! - expected), `gray at ${frame.t}`).toBeLessThan(3);
        }
    });

    it("fails on a file without video", async () => {
        const broken = path.join(dir, "broken.mp4");
        await writeFile(broken, "no video");
        await expect(decodeFrames(broken, 64, 48).next()).rejects.toThrow("plate read failed");
    });

    it("stops early when the reader gives up", async () => {
        for await (const frame of decodeFrames(clip, 64, 48)) {
            expect(frame.rgb).not.toBeNull();
            break;
        }
    });
});
