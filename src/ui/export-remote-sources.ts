// Lets the export read streamed recordings, whose placeholder Files are empty
// (src/remote-source.ts). The panel learns codec, size and frame rate from the
// MP4 index alone. An export run downloads the recordings its range needs into
// temporary storage and works on a copy of the trip that holds those files.
//
// The original is preferred. The lighter streamed copy stands in when the
// browser cannot read or, for a re-encode, decode the original.

import { throwIfCancelled } from "../abort-signals.js";
import { sliceTripChannelForRange } from "../export-range.js";
import { indexAllMp4Files } from "../indexer.js";
import { createLogger } from "../log.js";
import { readMp4BoxHeader } from "../parsers/internal/mp4-box-header.js";
import type { Channel } from "../parsers/types.js";
import { createRemoteSourceFile, remoteOriginalUrl, remoteSourceUrl, sourceByteSize } from "../remote-source.js";
import { type Trip, type TripFrame, tripAllCandidates, type VideoCandidate } from "../trips.js";
import { canDecodeVideoStream, type VideoStreamDecodeQuery } from "../video-decode-support.js";
import {
    isMatroskaName,
    isNonIsobmffContainerName,
    isRawHevcName,
    isTransportStreamName,
} from "../video-format-names.js";
import type { IndexedMp4, IndexerRepair } from "../workers/indexer-protocol.js";
import { isAllocationFailure } from "./allocation-failure.js";
import { applyIndexedMetadata } from "./ingest-candidate.js";
import { isQuotaExceededError } from "./quota-error.js";

const log = createLogger("export-remote-sources");

const PROBE_WINDOW_BYTES = 64 * 1024;
const MAX_TOP_LEVEL_BOXES = 32;
const MAX_MOOV_BYTES = 64 * 1024 * 1024;
const PROBE_CONCURRENCY = 4;
const MEMORY_COMPACT_BYTES = 16 * 1024 * 1024;
const STORE_DIR = "dashbase-export-sources";
const STALE_STORE_MS = 24 * 60 * 60 * 1000;
/** Containers only the server can read. */
const SERVER_ONLY_NAME = /\.(?:avi|h264|264)$/i;

/** The recording could not be fetched. */
export class RemoteSourceLoadError extends Error {
    constructor(message: string, cause?: unknown) {
        super(message, { cause });
        this.name = "RemoteSourceLoadError";
    }
}

export interface IndexedSource {
    indexed: IndexedMp4 | null;
    repair?: IndexerRepair;
}

interface SourceSink {
    write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
    finish(): Promise<Blob>;
    discard(): Promise<void>;
}

export interface SourceStore {
    open(): Promise<SourceSink>;
    dispose(): Promise<void>;
}

export interface RemoteSourceDeps {
    fetch: (url: string, init: RequestInit) => Promise<Response>;
    index: (file: File, signal?: AbortSignal) => Promise<IndexedSource>;
    canDecode: (query: VideoStreamDecodeQuery) => Promise<boolean>;
    openStore: () => Promise<SourceStore>;
}

/** One version of a recording. `indexed` is null when it is unknown before the download. */
interface SourceVersion {
    url: string;
    name: string;
    type: string;
    byteSize: number;
    indexed: IndexedMp4 | null;
    isCopy: boolean;
    canDecode: boolean;
}

interface SourcePlan {
    copy: SourceVersion;
    decode: SourceVersion;
    /** Tried when the downloaded original turns out unusable. */
    fallback: SourceVersion | null;
}

export interface FrameSize {
    width: number;
    height: number;
}

interface ViewEntry {
    version: SourceVersion;
    hasCopy: boolean;
}

interface CachedView {
    generation: number;
    trip: Trip;
}

const defaultDeps: RemoteSourceDeps = {
    fetch: (url, init) => fetch(url, { ...init, credentials: "include" }),
    index: indexWithWorker,
    canDecode: canDecodeVideoStream,
    openStore: openOpfsStore,
};

let deps = defaultDeps;
let plans = new WeakMap<File, Promise<SourcePlan>>();
let knownPlans = new WeakMap<File, SourcePlan>();
let failedProbes = new WeakSet<File>();
let views = new WeakMap<Trip, Partial<Record<"copy" | "decode", CachedView>>>();
let viewEntries = new WeakMap<File, ViewEntry>();
let generation = 0;
const probeQueue: Array<() => Promise<void>> = [];
let runningProbes = 0;

export function _resetForTests(overrides: Partial<RemoteSourceDeps> = {}): void {
    deps = { ...defaultDeps, ...overrides };
    plans = new WeakMap();
    knownPlans = new WeakMap();
    failedProbes = new WeakSet();
    views = new WeakMap();
    viewEntries = new WeakMap();
    generation = 0;
}

function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

function rangeFiles(trip: Trip, channels: readonly Channel[], startSec: number, endSec: number): File[] {
    const files = new Set<File>();
    for (const channel of channels) {
        for (const segment of sliceTripChannelForRange(trip, channel, startSec, endSec)) {
            if (remoteSourceUrl(segment.file) !== null) files.add(segment.file);
        }
    }
    return [...files];
}

export interface RemoteRange {
    trip: Trip;
    channels: readonly Channel[];
    startSec: number;
    endSec: number;
    /** The export decodes the recordings; a stream copy does not. */
    needsDecode: boolean;
}

export function rangeHasRemoteSources(range: Omit<RemoteRange, "needsDecode">): boolean {
    return rangeFiles(range.trip, range.channels, range.startSec, range.endSec).length > 0;
}

/* --------------------------------- probing -------------------------------- */

/** Starts reading what the panel needs to know. `onReady` runs once new facts are in. */
export function probeRemoteSources(range: RemoteRange, onReady: () => void): void {
    const pending: Promise<unknown>[] = [];
    for (const file of rangeFiles(range.trip, range.channels, range.startSec, range.endSec)) {
        if (plans.has(file) || failedProbes.has(file)) continue;
        pending.push(
            planFor(file).catch((err: unknown) => {
                // The export run asks again and reports a lasting failure.
                failedProbes.add(file);
                log.warn("remote source probe failed", { err: errorText(err) });
            }),
        );
    }
    if (pending.length > 0) void Promise.all(pending).then(onReady);
}

function planFor(file: File): Promise<SourcePlan> {
    let plan = plans.get(file);
    if (!plan) {
        const known = knownPlans;
        const cache = plans;
        plan = queued(() => planSource(file));
        cache.set(file, plan);
        plan.then(
            (result) => {
                known.set(file, result);
                generation += 1;
            },
            () => cache.delete(file),
        );
    }
    return plan;
}

function queued<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        probeQueue.push(() => run().then(resolve, reject));
        pumpQueue();
    });
}

function pumpQueue(): void {
    while (runningProbes < PROBE_CONCURRENCY && probeQueue.length > 0) {
        const next = probeQueue.shift()!;
        runningProbes += 1;
        void next().finally(() => {
            runningProbes -= 1;
            pumpQueue();
        });
    }
}

async function planSource(file: File): Promise<SourcePlan> {
    const streamUrl = remoteSourceUrl(file)!;
    const originalUrl = remoteOriginalUrl(file)!;
    const original: SourceVersion = {
        url: originalUrl,
        name: file.name,
        type: file.type,
        byteSize: sourceByteSize(file),
        indexed: null,
        isCopy: false,
        canDecode: true,
    };
    const hasCopy = streamUrl !== originalUrl;
    if (hasCopy && SERVER_ONLY_NAME.test(file.name)) {
        const copy = await probeCopy(streamUrl, file.name);
        return { copy, decode: copy, fallback: null };
    }
    const probe = await probeIndex(originalUrl, file.name);
    if (probe.status === "indexed") {
        original.indexed = probe.indexed;
        original.canDecode = await canDecode(probe.indexed);
    }
    if (!hasCopy) return { copy: original, decode: original, fallback: null };
    if (probe.status === "unknown") {
        // Without an index up front, the downloaded file decides.
        return { copy: original, decode: original, fallback: copyVersion(streamUrl, file.name, original.byteSize) };
    }
    if (probe.status === "indexed" && original.indexed?.codec && original.canDecode) {
        return { copy: original, decode: original, fallback: null };
    }
    const copy = await probeCopy(streamUrl, file.name);
    return { copy: original.indexed?.codec ? original : copy, decode: copy, fallback: null };
}

function copyVersion(url: string, name: string, byteSize: number): SourceVersion {
    // Container handling follows the file name, and the copy is always MP4.
    const base = name.replace(/\.[^./]+$/, "");
    return { url, name: `${base}.mp4`, type: "video/mp4", byteSize, indexed: null, isCopy: true, canDecode: true };
}

async function probeCopy(url: string, name: string): Promise<SourceVersion> {
    const copy = copyVersion(url, name, 0);
    const probe = await probeIndex(url, copy.name);
    copy.byteSize = probe.byteSize;
    if (probe.status === "indexed") {
        copy.indexed = probe.indexed;
        copy.canDecode = await canDecode(probe.indexed);
    }
    return copy;
}

async function canDecode(indexed: IndexedMp4): Promise<boolean> {
    if (!indexed.codec) return true;
    try {
        return await deps.canDecode({
            codec: indexed.codec,
            codecString: indexed.videoCodecString,
            width: indexed.width,
            height: indexed.height,
        });
    } catch (err) {
        log.warn("decode probe failed", { err: errorText(err) });
        return true;
    }
}

type IndexProbe =
    | { status: "indexed"; indexed: IndexedMp4; byteSize: number }
    | { status: "unreadable" | "unknown"; byteSize: number };

async function probeIndex(url: string, name: string): Promise<IndexProbe> {
    if (isNonIsobmffContainerName(name) || isRawHevcName(name)) return { status: "unknown", byteSize: 0 };
    const reader = await openRangeReader(url);
    if (!reader) return { status: "unknown", byteSize: 0 };
    const moov = await readRemoteMoov(reader);
    if (moov === "unknown") return { status: "unknown", byteSize: reader.size };
    if (!moov) return { status: "unreadable", byteSize: reader.size };
    // The indexer reads nothing outside the moov box.
    const { indexed } = await deps.index(new File([moov], name));
    return indexed
        ? { status: "indexed", indexed, byteSize: reader.size }
        : { status: "unreadable", byteSize: reader.size };
}

interface RangeReader {
    size: number;
    read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>>;
}

async function fetchRange(url: string, start: number, end: number): Promise<Response> {
    try {
        return await deps.fetch(url, { headers: { range: `bytes=${start}-${end - 1}` } });
    } catch (err) {
        throw new RemoteSourceLoadError("remote source request failed", err);
    }
}

async function bodyOf(response: Response): Promise<Uint8Array<ArrayBuffer>> {
    try {
        return new Uint8Array(await response.arrayBuffer());
    } catch (err) {
        throw new RemoteSourceLoadError("remote source read failed", err);
    }
}

/** Null when the server does not answer ranges. */
async function openRangeReader(url: string): Promise<RangeReader | null> {
    const first = await fetchRange(url, 0, PROBE_WINDOW_BYTES);
    if (first.status === 200) {
        await first.body?.cancel().catch(() => {});
        return null;
    }
    if (first.status !== 206) throw new RemoteSourceLoadError(`remote source answered ${first.status}`);
    const size = Number(/\/(\d+)$/.exec(first.headers.get("content-range") ?? "")?.[1]);
    if (!size) {
        await first.body?.cancel().catch(() => {});
        return null;
    }
    let windowStart = 0;
    let window = await bodyOf(first);
    const load = async (start: number, end: number) => {
        const response = await fetchRange(url, start, end);
        if (response.status !== 206) throw new RemoteSourceLoadError(`remote source answered ${response.status}`);
        const bytes = await bodyOf(response);
        if (bytes.byteLength !== end - start) throw new RemoteSourceLoadError("remote source range is short");
        return bytes;
    };
    return {
        size,
        async read(start, end) {
            const stop = Math.min(end, size);
            if (start < windowStart || stop > windowStart + window.byteLength) {
                if (stop - start > PROBE_WINDOW_BYTES) return load(start, stop);
                window = await load(start, Math.min(size, start + PROBE_WINDOW_BYTES));
                windowStart = start;
            }
            return window.subarray(start - windowStart, stop - windowStart);
        },
    };
}

async function readRemoteMoov(reader: RangeReader): Promise<Uint8Array<ArrayBuffer> | "unknown" | null> {
    let pos = 0;
    for (let i = 0; i < MAX_TOP_LEVEL_BOXES; i++) {
        if (pos + 8 > reader.size) return null;
        const head = await reader.read(pos, pos + 16);
        const box = readMp4BoxHeader(new DataView(head.buffer, head.byteOffset, head.byteLength), 0, reader.size - pos);
        if (!box) return null;
        if (box.type === "moov") return box.size > MAX_MOOV_BYTES ? "unknown" : reader.read(pos, pos + box.size);
        pos += box.size;
    }
    return "unknown";
}

async function indexWithWorker(file: File, signal?: AbortSignal): Promise<IndexedSource> {
    let result: IndexedSource = { indexed: null };
    await indexAllMp4Files(
        [file],
        (_done, _total, _file, indexed, _moov, repair) => {
            result = { indexed, repair };
        },
        1,
        signal,
    );
    throwIfCancelled(signal);
    return result;
}

/* ------------------------------ trip copies ------------------------------- */

function withMetadata(candidate: VideoCandidate, file: File, source: IndexedSource): VideoCandidate {
    const copy: VideoCandidate = {
        ...candidate,
        file,
        isTransportStream: isTransportStreamName(file.name),
        isMatroska: isMatroskaName(file.name),
    };
    if (source.indexed) {
        applyIndexedMetadata(copy, source.indexed, source.repair);
        // The trip timeline was built from these; slices must stay where they are.
        copy.durationSec = candidate.durationSec;
        copy.createdUtc = candidate.createdUtc;
        copy.width ??= candidate.width;
        copy.height ??= candidate.height;
    }
    return copy;
}

function substitute(trip: Trip, replace: (candidate: VideoCandidate) => VideoCandidate): Trip {
    const replaced = new Map<VideoCandidate, VideoCandidate>();
    for (const candidate of tripAllCandidates(trip)) replaced.set(candidate, replace(candidate));
    const frames = trip.frames.map((frame): TripFrame => {
        const channels: TripFrame["channels"] = {};
        for (const channel of Object.keys(frame.channels) as Channel[]) {
            const candidate = frame.channels[channel];
            if (candidate) channels[channel] = replaced.get(candidate) ?? candidate;
        }
        return { ...frame, channels };
    });
    return { ...trip, frames };
}

function versionFor(plan: SourcePlan, needsDecode: boolean): SourceVersion {
    return needsDecode ? plan.decode : plan.copy;
}

/**
 * The trip as the export will see it, as far as probes have told. Its files
 * stay empty placeholders; only estimates and capability checks read it.
 */
export function remoteExportView(trip: Trip, needsDecode: boolean): Trip {
    const key = needsDecode ? "decode" : "copy";
    const cached = views.get(trip) ?? {};
    const hit = cached[key];
    if (hit?.generation === generation) return hit.trip;
    let hasAny = false;
    const view = substitute(trip, (candidate) => {
        const plan = knownPlans.get(candidate.file);
        if (!plan) return candidate;
        hasAny = true;
        const version = versionFor(plan, needsDecode);
        const url = remoteSourceUrl(candidate.file)!;
        const file = createRemoteSourceFile({
            filename: version.name,
            url,
            byteSize: version.byteSize || sourceByteSize(candidate.file),
            contentType: version.type,
        });
        viewEntries.set(file, { version, hasCopy: url !== remoteOriginalUrl(candidate.file) });
        const copy = withMetadata(candidate, file, { indexed: version.indexed });
        // HEVC keeps the export's own "plays but cannot be edited" verdict.
        if (!version.canDecode && copy.codec !== "hevc") copy.canPlay = false;
        return copy;
    });
    const result = hasAny ? view : trip;
    cached[key] = { generation, trip: result };
    views.set(trip, cached);
    return result;
}

/**
 * Picture size of the original behind a camera that plays a lighter copy.
 * Null when the played size is the exported one. Takes a view or a loaded trip.
 */
export function remoteOriginalSize(trip: Trip, channel: Channel, startSec: number, endSec: number): FrameSize | null {
    const file = sliceTripChannelForRange(trip, channel, startSec, endSec)[0]?.file;
    const entry = file && viewEntries.get(file);
    if (!entry?.hasCopy || entry.version.isCopy) return null;
    const indexed = entry.version.indexed;
    if (!indexed?.width || !indexed.height) return null;
    const isTurned = indexed.rotation === 90 || indexed.rotation === 270;
    return isTurned
        ? { width: indexed.height, height: indexed.width }
        : { width: indexed.width, height: indexed.height };
}

/* -------------------------------- download -------------------------------- */

export interface LoadedRemoteSources {
    /** Copy of the trip whose recordings in range hold their bytes. */
    trip: Trip;
    /** Removes the downloaded files. */
    release(): Promise<void>;
}

export async function loadRemoteSources(
    range: RemoteRange,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
): Promise<LoadedRemoteSources> {
    const files = rangeFiles(range.trip, range.channels, range.startSec, range.endSec);
    const chosen: Array<{ file: File; plan: SourcePlan; version: SourceVersion }> = [];
    for (const file of files) {
        const plan = await unlessAborted(planFor(file), signal);
        chosen.push({ file, plan, version: versionFor(plan, range.needsDecode) });
    }
    const total = chosen.reduce((sum, entry) => sum + Math.max(1, entry.version.byteSize), 0);
    const store = await deps.openStore();
    const release = () => store.dispose().catch((err: unknown) => log.warn("cleanup failed", { err: errorText(err) }));
    try {
        const loaded = new Map<File, IndexedSource & { file: File }>();
        let done = 0;
        for (const { file, plan, version } of chosen) {
            const share = Math.max(1, version.byteSize);
            const fetchVersion = async (next: SourceVersion) => {
                const blob = await download(next, store, signal, (got, size) => {
                    onProgress(Math.min(1, (done + share * Math.min(1, got / Math.max(1, size))) / total));
                });
                const local = new File([blob], next.name, { type: next.type, lastModified: file.lastModified });
                const source = await deps.index(local, signal);
                throwIfCancelled(signal);
                return { local, source };
            };
            let used = version;
            let result = await fetchVersion(used);
            if (plan.fallback && !(await isUsable(result.source.indexed, range.needsDecode))) {
                log.info("original unusable here, exporting from the streamed copy");
                used = plan.fallback;
                result = await fetchVersion(used);
            }
            done += share;
            const { local, source } = result;
            const decodable = !range.needsDecode || !source.indexed || (await canDecode(source.indexed));
            loaded.set(file, { file: local, ...source });
            const entry: ViewEntry = {
                version: { ...used, indexed: source.indexed, canDecode: decodable },
                hasCopy: remoteSourceUrl(file) !== remoteOriginalUrl(file),
            };
            viewEntries.set(local, entry);
        }
        const trip = substitute(range.trip, (candidate) => {
            const source = loaded.get(candidate.file);
            if (!source) return candidate;
            const copy = withMetadata(candidate, source.file, source);
            const entry = viewEntries.get(source.file)!;
            // A container repair swaps the file.
            viewEntries.set(copy.file, entry);
            if (!entry.version.canDecode && copy.codec !== "hevc") copy.canPlay = false;
            return copy;
        });
        log.info("remote sources loaded", { count: files.length });
        return { trip, release };
    } catch (err) {
        await release();
        throwIfCancelled(signal);
        throw err;
    }
}

async function isUsable(indexed: IndexedMp4 | null, needsDecode: boolean): Promise<boolean> {
    if (!indexed?.codec) return false;
    return !needsDecode || canDecode(indexed);
}

function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const abort = () => reject(new DOMException("aborted", "AbortError"));
        if (signal.aborted) abort();
        signal.addEventListener("abort", abort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
}

async function download(
    version: SourceVersion,
    store: SourceStore,
    signal: AbortSignal,
    onBytes: (got: number, size: number) => void,
): Promise<Blob> {
    throwIfCancelled(signal);
    const network = async <T>(run: () => Promise<T>): Promise<T> => {
        try {
            return await run();
        } catch (err) {
            throwIfCancelled(signal);
            throw new RemoteSourceLoadError("remote source download failed", err);
        }
    };
    const response = await network(() => deps.fetch(version.url, { signal }));
    if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new RemoteSourceLoadError(`remote source answered ${response.status}`);
    }
    const expected = response.headers.has("content-encoding") ? 0 : Number(response.headers.get("content-length")) || 0;
    const reader = response.body.getReader();
    let sink: SourceSink | null = null;
    try {
        sink = await store.open();
        let got = 0;
        for (;;) {
            const chunk = await network(() => reader.read());
            throwIfCancelled(signal);
            if (chunk.done) break;
            await sink.write(chunk.value as Uint8Array<ArrayBuffer>);
            got += chunk.value.byteLength;
            onBytes(got, expected || version.byteSize);
        }
        if (got === 0 || (expected > 0 && got !== expected)) {
            throw new RemoteSourceLoadError("remote source download is incomplete");
        }
        return await sink.finish();
    } catch (err) {
        await reader.cancel().catch(() => {});
        await sink?.discard().catch(() => {});
        throw err;
    }
}

/* --------------------------------- storage -------------------------------- */

export function openMemoryStore(): SourceStore {
    return {
        async open() {
            let parts: BlobPart[] = [];
            let loose = 0;
            return {
                async write(chunk) {
                    parts.push(chunk);
                    loose += chunk.byteLength;
                    if (loose >= MEMORY_COMPACT_BYTES) {
                        parts = [new Blob(parts)];
                        loose = 0;
                    }
                },
                async finish() {
                    const blob = new Blob(parts);
                    parts = [];
                    return blob;
                },
                async discard() {
                    parts = [];
                },
            };
        },
        async dispose() {},
    };
}

/** A directory of its own per run in the origin private file system; memory where that is missing. */
async function openOpfsStore(): Promise<SourceStore> {
    const name = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let unlock = () => {};
    try {
        if (!navigator.storage?.getDirectory) return openMemoryStore();
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(STORE_DIR, { create: true });
        unlock = await holdLock(name);
        await removeStaleStores(root);
        const dir = await root.getDirectoryHandle(name, { create: true });
        const dispose = async () => {
            try {
                await root.removeEntry(name, { recursive: true });
            } finally {
                unlock();
            }
        };
        let count = 0;
        const create = () => dir.getFileHandle(`${count++}.bin`, { create: true });
        const probe = await create();
        // Older WebKit writes to this storage from workers only.
        if (typeof probe.createWritable !== "function") {
            await dispose();
            return openMemoryStore();
        }
        return {
            async open() {
                const handle = await create();
                const writable = await handle.createWritable();
                return {
                    write: (chunk) => writable.write(chunk),
                    async finish() {
                        await writable.close();
                        return handle.getFile();
                    },
                    discard: () => writable.abort(),
                };
            },
            dispose,
        };
    } catch (err) {
        unlock();
        if (isQuotaExceededError(err) || isAllocationFailure(err)) throw err;
        log.warn("no private storage for export sources, using memory", { err: errorText(err) });
        return openMemoryStore();
    }
}

/** Marks a run's directory as in use across tabs. */
function holdLock(name: string): Promise<() => void> {
    if (!navigator.locks) return Promise.resolve(() => {});
    return new Promise((resolve, reject) => {
        navigator.locks
            .request(`${STORE_DIR}/${name}`, () => new Promise<void>((release) => resolve(release)))
            .catch(reject);
    });
}

/** Removes what a closed tab left behind. */
async function removeStaleStores(root: FileSystemDirectoryHandle): Promise<void> {
    const names: string[] = [];
    for await (const name of root.keys()) names.push(name);
    for (const name of names) {
        const remove = () => root.removeEntry(name, { recursive: true }).catch(() => {});
        if (navigator.locks) {
            await navigator.locks.request(`${STORE_DIR}/${name}`, { ifAvailable: true }, async (lock) => {
                if (lock) await remove();
            });
        } else if (Date.now() - Number.parseInt(name, 10) > STALE_STORE_MS) await remove();
    }
}
