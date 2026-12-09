import { createWriteStream } from "node:fs";
import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Deps } from "./deps.js";
import type { GpsPoint } from "./gps-text.js";
import type { AssetRow } from "./store/types.js";

/** Downloads a stored video and reads its embedded GPS. The temp file is removed. */
export async function extractStoredGps(deps: Deps, asset: AssetRow): Promise<GpsPoint[]> {
    const head = await deps.storage.head(asset.storageKey);
    if (!head) return [];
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
        return await extractor.extractEmbeddedGps(file as File);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function loadExtractor(): Promise<{
    extractEmbeddedGps(file: File): Promise<GpsPoint[]>;
}> {
    const specifier = new URL("../../src/cloud/node-gps.ts", import.meta.url).href;
    return (await import(specifier)) as {
        extractEmbeddedGps(file: File): Promise<GpsPoint[]>;
    };
}
