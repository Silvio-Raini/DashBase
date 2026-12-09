import { createWriteStream, existsSync, openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Deps } from "./deps.js";
import type { AssetRow, GpsPoint } from "./store/types.js";

export interface StoredEvent {
    offsetSec: number;
    kind: "brake";
    severity: number;
}

export interface StoredTelemetry {
    points: GpsPoint[];
    events: StoredEvent[];
}

/** Downloads a stored video and reads its embedded GPS and telemetry. The temp file is removed. */
export async function extractStoredTelemetry(deps: Deps, asset: AssetRow): Promise<StoredTelemetry> {
    const head = await deps.storage.head(asset.storageKey);
    if (!head) return { points: [], events: [] };
    const dir = await mkdtemp(join(tmpdir(), "dashbase-gps-"));
    const ext = asset.filename.match(/\.[a-z0-9]+$/i)?.[0] ?? ".mp4";
    const path = join(dir, `${asset.id}${ext}`);
    try {
        const opened = await deps.storage.open(asset.storageKey);
        // The storage type uses the DOM stream. The S3 adapter returns Node's web stream.
        const body = opened.body as unknown as Parameters<typeof Readable.fromWeb>[0];
        await pipeline(Readable.fromWeb(body), createWriteStream(path));
        const extractor = await loadExtractor();
        // new File() drops this blob's disk backing. Await the read before
        // finally removes the temp file; a bare return would delete it first.
        const blob = await openAsBlob(path);
        const file = blob as Blob & { name: string };
        file.name = asset.filename;
        return await extractor.extractEmbeddedTelemetry(file as File);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/**
 * The image ships only server/, so it carries the extractor as the bundle
 * built by scripts/build-server-gps.mjs. A checkout reads the web sources.
 */
async function loadExtractor(): Promise<{
    extractEmbeddedTelemetry(file: File): Promise<StoredTelemetry>;
}> {
    const bundled = new URL("../gps/node-gps.mjs", import.meta.url);
    const specifier = existsSync(bundled) ? bundled.href : new URL("../../src/cloud/node-gps.ts", import.meta.url).href;
    return (await import(specifier)) as {
        extractEmbeddedTelemetry(file: File): Promise<StoredTelemetry>;
    };
}
