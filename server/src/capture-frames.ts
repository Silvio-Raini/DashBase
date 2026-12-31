import { existsSync } from "node:fs";

export type CaptureChannel = "front" | "rear" | "interior" | "side";

/** Mirrors the exports of src/cloud/capture-frames.ts. */
interface CaptureFrames {
    filenameFacts(filename: string): {
        startMs: number | null;
        channel: CaptureChannel | null;
        confident: boolean;
        parking: boolean;
    };
    groupCaptures(
        recordings: readonly {
            id: string;
            filename: string;
            owner: string;
            fallbackStartMs: number | null;
            fallbackChannel: string | null;
            durationSec: number | null;
        }[],
    ): { id: string; channel: CaptureChannel }[][];
}

// The image ships only server/, so it carries the editor's grouping as the
// bundle built by scripts/build-server-gps.mjs. A checkout reads the web
// sources. Loaded up front: lists, counts and the worker group synchronously.
const bundled = new URL("../gps/capture-frames.mjs", import.meta.url);
const specifier = existsSync(bundled)
    ? bundled.href
    : new URL("../../src/cloud/capture-frames.ts", import.meta.url).href;

// A computed specifier has no static type.
export const captureFrames = (await import(specifier)) as CaptureFrames;
