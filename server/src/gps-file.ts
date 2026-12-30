import { createWriteStream, existsSync, openAsBlob } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Deps } from "./deps.js";
import type { ObjectStorage } from "./storage/s3.js";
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

/** Covers a whole upload queue; an evicted file is only read again. */
const EMPTY_READS_LIMIT = 5000;

/**
 * Local files this process read without finding GPS. Kept in memory only, so
 * a restart, and with it any newer extractor, reads every file again.
 */
const emptyReads = new WeakMap<ObjectStorage, Map<string, string>>();

/** Reads the embedded GPS and telemetry of a stored video. */
export async function extractStoredTelemetry(deps: Deps, asset: AssetRow): Promise<StoredTelemetry> {
    const head = await deps.storage.head(asset.storageKey);
    if (!head) return { points: [], events: [] };
    const local = await localPathOf(deps, asset.storageKey);
    return local ? readInPlace(deps, asset, local) : readCopy(deps, asset);
}

/**
 * Like extractStoredTelemetry, for a check that follows an earlier read. A
 * local file found without GPS is not read again while it is unchanged.
 */
export async function recheckStoredTelemetry(deps: Deps, asset: AssetRow): Promise<StoredTelemetry> {
    const known = emptyReads.get(deps.storage)?.get(asset.storageKey);
    if (known !== undefined) {
        const local = await localPathOf(deps, asset.storageKey);
        const stamp = local ? await fileStamp(local).catch(() => null) : null;
        if (local && stamp && known === readKey(asset, local, stamp)) return { points: [], events: [] };
    }
    return extractStoredTelemetry(deps, asset);
}

/** Everything an empty result depends on within one process. */
function readKey(asset: AssetRow, path: string, stamp: string): string {
    return JSON.stringify([asset.filename, path, stamp]);
}

function rememberRead(deps: Deps, asset: AssetRow, key: string, telemetry: StoredTelemetry): void {
    let reads = emptyReads.get(deps.storage);
    if (!reads) {
        reads = new Map();
        emptyReads.set(deps.storage, reads);
    }
    reads.delete(asset.storageKey);
    if (telemetry.points.length > 0 || telemetry.events.length > 0) return;
    reads.set(asset.storageKey, key);
    if (reads.size > EMPTY_READS_LIMIT) {
        const oldest = reads.keys().next().value;
        if (oldest !== undefined) reads.delete(oldest);
    }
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
    rememberRead(deps, asset, readKey(asset, path, before), telemetry);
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
