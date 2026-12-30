import { createWriteStream, existsSync, openAsBlob } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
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

interface Extractor {
    extractEmbeddedTelemetry(file: File): Promise<StoredTelemetry>;
}

/** Reads the embedded GPS and telemetry of a stored video. */
export async function extractStoredTelemetry(deps: Deps, asset: AssetRow): Promise<StoredTelemetry> {
    const head = await deps.storage.head(asset.storageKey);
    if (!head) return { points: [], events: [] };
    const local = await localPathOf(deps, asset.storageKey);
    return local ? readInPlace(deps, asset, local) : readCopy(deps, asset);
}

async function localPathOf(deps: Deps, storageKey: string): Promise<string | null> {
    return deps.storage.localPath ? deps.storage.localPath(storageKey) : null;
}

/** Reads a file on local disk where it is stored. */
async function readInPlace(deps: Deps, asset: AssetRow, path: string): Promise<StoredTelemetry> {
    const extractor = await loadExtractor();
    const before = await fileStamp(path);
    const telemetry = await readTelemetry(extractor, path, asset.filename);
    // The extractors take some read errors for a file without GPS, so a file
    // deleted or moved meanwhile (see migrateObjectStorage) must fail here.
    const after = (await localPathOf(deps, asset.storageKey)) === path ? await fileStamp(path).catch(() => null) : null;
    if (after !== before) throw new Error("stored file changed while reading gps");
    return telemetry;
}

/** Identifies one unchanged version of a file. */
async function fileStamp(path: string): Promise<string> {
    const info = await stat(path, { bigint: true });
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

/** Downloads a stored video without a local path and reads the copy. The temp file is removed. */
async function readCopy(deps: Deps, asset: AssetRow): Promise<StoredTelemetry> {
    const dir = await mkdtemp(join(tmpdir(), "dashbase-gps-"));
    const ext = asset.filename.match(/\.[a-z0-9]+$/i)?.[0] ?? ".mp4";
    const path = join(dir, `${asset.id}${ext}`);
    try {
        const opened = await deps.storage.open(asset.storageKey);
        // The storage type uses the DOM stream. The S3 adapter returns Node's web stream.
        const body = opened.body as unknown as Parameters<typeof Readable.fromWeb>[0];
        await pipeline(Readable.fromWeb(body), createWriteStream(path));
        const extractor = await loadExtractor();
        // Await the read before finally removes the temp file; a bare return would delete it first.
        return await readTelemetry(extractor, path, asset.filename);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function readTelemetry(extractor: Extractor, path: string, filename: string): Promise<StoredTelemetry> {
    // new File() drops this blob's disk backing.
    const blob = await openAsBlob(path);
    const file = blob as Blob & { name: string };
    file.name = filename;
    return extractor.extractEmbeddedTelemetry(file as File);
}

/**
 * The image ships only server/, so it carries the extractor as the bundle
 * built by scripts/build-server-gps.mjs. A checkout reads the web sources.
 */
async function loadExtractor(): Promise<Extractor> {
    const bundled = new URL("../gps/node-gps.mjs", import.meta.url);
    const specifier = existsSync(bundled) ? bundled.href : new URL("../../src/cloud/node-gps.ts", import.meta.url).href;
    return (await import(specifier)) as Extractor;
}
