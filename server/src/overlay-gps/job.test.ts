import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "../deps.js";
import { DEV_COOKIE_SECRET, type Env } from "../env.js";
import { backfillGps, runDueJobs } from "../jobs.js";
import { GPS_JOB, INGEST_JOB, initialSteps, OVERLAY_GPS_JOB, queuedJob } from "../processing-state.js";
import { createFsStorage } from "../storage/fs.js";
import { createStoragePathConfig } from "../storage-path.js";
import { createMemoryStore } from "../store/memory.js";
import type { AssetRow, GpsPoint } from "../store/types.js";
import { OVERLAY_GPS_VERSION } from "./job.js";
import type { OverlayGpsReader } from "./read.js";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../tests/testdata");
const COORDS = "overlay-gps/overlay-coords.mp4";
const UNREADABLE = "overlay-gps/overlay-unreadable.mp4";
const PLAIN = "no-gps-h264/clip-no-gps.mp4";
const EMBEDDED = "gopro-gpmf/hero5-trimmed.mp4";
const BATCH = "11111111-1111-4111-8111-111111111111";
const FRONT = "2026_0601_120000_F.MP4";
const REAR = "2026_0601_120000_R.MP4";
const GPX = Buffer.from(
    `<gpx><trkseg><trkpt lon="13.4" lat="52.5"><time>2026-06-01T12:00:00Z</time></trkpt><trkpt lat="52.6" lon="13.5"><time>2026-06-01T12:00:02Z</time></trkpt></trkseg></gpx>`,
);
const READ: GpsPoint[] = [0, 1, 2].map((t) => ({ lat: 48.1 + t * 0.0001, lon: 11.5, t }));

// Every case runs ffmpeg and the GPS extractors on real files.
vi.setConfig({ testTimeout: 60_000 });

const dirs: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function harness(reader?: OverlayGpsReader["readOverlay"]) {
    const dir = await mkdtemp(path.join(tmpdir(), "dashbase-overlay-gps-"));
    dirs.push(dir);
    const env: Env = {
        databaseUrl: "postgres://unused",
        publicOrigin: "http://localhost:5173",
        cookieSecret: DEV_COOKIE_SECRET,
        cookieSecure: false,
        sessionTtlSec: 24 * 3600,
        maxUploadBytes: 8 * 1024 * 1024,
        trustProxy: false,
        s3Endpoint: "http://127.0.0.1:9000",
        s3Region: "us-east-1",
        s3Bucket: "dashbase",
        s3AccessKey: "key",
        s3SecretKey: "secret",
        port: 8787,
        worker: false,
        staticDir: null,
        dataDir: dir,
    };
    let now = Date.parse("2026-06-01T12:00:00.000Z");
    const deps: Deps = {
        env,
        store: createMemoryStore(),
        storage: createFsStorage(async () => dir),
        storagePath: createStoragePathConfig({
            load: async () => dir,
            save: async () => {},
            validate: async () => {},
            seedDefault: true,
            defaultPath: () => dir,
        }),
        now: () => new Date(now),
        plates: { readOriginal: async () => [] },
        overlayGps: reader ? { readOverlay: reader } : undefined,
    };
    const userId = randomUUID();
    await deps.store.insertUser({
        id: userId,
        email: "admin@example.com",
        username: "operator",
        isOperator: true,
        passwordHash: "unused",
        displayName: "Operator",
        createdAt: deps.now().toISOString(),
    });
    let tag = 0;
    const at = () => deps.now().toISOString();

    /** Stores a file; each copy of a clip gets its own hash. */
    async function store(filename: string, source: string | Buffer, patch: Partial<AssetRow> = {}) {
        now += 1000;
        tag += 1;
        const isVideo = typeof source === "string";
        const bytes = isVideo
            ? Buffer.concat([
                  await readFile(path.join(FIXTURES, source)),
                  Buffer.from([0, 0, 0, 9, 0x66, 0x72, 0x65, 0x65, tag]),
              ])
            : source;
        const id = randomUUID();
        await deps.storage.put(id, bytes, "video/mp4");
        await deps.store.insertAsset({
            id,
            userId,
            filename,
            contentType: isVideo ? "video/mp4" : "application/gpx+xml",
            byteSize: bytes.byteLength,
            storageKey: id,
            kind: isVideo ? "original" : "sidecar",
            batchId: patch.batchId ?? null,
            parentAssetId: patch.parentAssetId ?? null,
            createdAt: at(),
        });
        await deps.store.updateAsset(id, { status: "processing", ...patch }, at());
        return id;
    }
    const asset = async (id: string) => (await deps.store.getAssetById(id))!;
    async function queue(id: string, kind = INGEST_JOB) {
        await deps.store.enqueueJob(queuedJob(await asset(id), kind, 3, at()));
    }
    async function upload(filename: string, source: string | Buffer, patch: Partial<AssetRow> = {}) {
        const id = await store(filename, source, patch);
        await queue(id);
        return id;
    }
    /** A recording processed before the overlay reader existed. */
    async function existing(filename: string, source: string, points: GpsPoint[] = [], patch: Partial<AssetRow> = {}) {
        const id = await store(filename, source, { status: "ready", durationSec: 12, ...patch });
        await deps.store.upsertGpsSummary({
            id: randomUUID(),
            userId,
            assetId: id,
            pointCount: points.length,
            startedAt: null,
            endedAt: null,
            distanceM: null,
            maxSpeedMps: null,
            createdAt: at(),
            points,
            telemetryVersion: 1,
        });
        return id;
    }
    async function drain() {
        for (let i = 0; i < 40; i += 1) {
            if ((await runDueJobs(deps, 1)) > 0) continue;
            now += 20_000;
            if ((await runDueJobs(deps, 1)) === 0) return;
        }
        throw new Error("jobs did not drain");
    }
    async function overlayJobs(id: string) {
        return (await deps.store.listJobsForAssets([id])).filter((job) => job.kind === OVERLAY_GPS_JOB);
    }
    /** Runs jobs until every given asset waits for its overlay read. */
    async function runUntilOverlay(ids: string[]) {
        for (let i = 0; i < 20; i += 1) {
            const jobs = (await Promise.all(ids.map(overlayJobs))).flat();
            if (jobs.length === ids.length) return;
            await runDueJobs(deps, 1);
        }
        throw new Error("overlay jobs were not queued");
    }
    /** Storage keys whose embedded GPS is read from now on; only that read asks for the head. */
    function watchFileReads(): string[] {
        const reads: string[] = [];
        const head = deps.storage.head.bind(deps.storage);
        deps.storage.head = async (key) => {
            if (!key.includes(".")) reads.push(key);
            return head(key);
        };
        return reads;
    }
    return {
        deps,
        store,
        asset,
        queue,
        upload,
        existing,
        drain,
        overlayJobs,
        runUntilOverlay,
        watchFileReads,
        points: deps.store.gpsPoints,
    };
}

describe("overlay GPS during processing", () => {
    it("holds the recording until the overlay is read and stores it as its track", async () => {
        const h = await harness();
        const id = await h.upload(FRONT, COORDS);
        await runDueJobs(h.deps, 2);
        expect(await h.asset(id)).toMatchObject({ status: "processing", processingSteps: { gps: "waiting" } });
        expect(await h.overlayJobs(id)).toMatchObject([
            { status: "queued", payload: { version: OVERLAY_GPS_VERSION } },
        ]);

        await h.drain();
        const done = await h.asset(id);
        expect(done).toMatchObject({ status: "ready", hasGps: true, processingSteps: { gps: "done" } });
        expect(done.distanceM).toBeGreaterThan(100);
        expect(done.maxSpeedMps).toBeCloseTo(49 / 3.6, 1);
        const points = await h.points(id);
        expect(points).toHaveLength(12);
        expect(points[0]).toMatchObject({ lat: 48.1, lon: 11.5, t: 0 });
    });

    it("releases a recording with an unreadable overlay without GPS", async () => {
        const h = await harness();
        const id = await h.upload(FRONT, UNREADABLE);
        await h.drain();
        expect(await h.asset(id)).toMatchObject({
            status: "ready",
            hasGps: false,
            processingSteps: { gps: "skipped" },
        });
        expect(await h.points(id)).toEqual([]);
    });

    it("releases the recording without GPS when the reader fails", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const h = await harness(async () => {
            throw new Error("Command failed: ffmpeg -i https://storage.example/secret\nmore");
        });
        const id = await h.upload(FRONT, PLAIN);
        await h.drain();
        expect(await h.asset(id)).toMatchObject({
            status: "ready",
            hasGps: false,
            error: null,
            processingSteps: { gps: "skipped" },
        });
        expect(log).toHaveBeenCalledWith("overlay gps read failed", id, "ffmpeg failed");
    });

    it("releases the recording when an interrupted read is not tried again", async () => {
        const h = await harness(async () => READ);
        const id = await h.store(FRONT, PLAIN, { durationSec: 12 });
        const at = h.deps.now().toISOString();
        const steps = Object.fromEntries(Object.keys(initialSteps()).map((step) => [step, "done"]));
        await h.deps.store.setProcessingSteps(id, { ...steps, gps: "waiting" }, "replace");
        await h.deps.store.enqueueJob({ ...queuedJob(await h.asset(id), INGEST_JOB, 5, at), status: "succeeded" });
        await h.deps.store.enqueueJob({ ...queuedJob(await h.asset(id), OVERLAY_GPS_JOB, 1, at), attempts: 1 });
        await h.drain();
        expect(await h.asset(id)).toMatchObject({
            status: "ready",
            hasGps: false,
            processingSteps: { gps: "skipped" },
        });
    });

    it("never reads the overlay of a recording with embedded GPS", async () => {
        const reader = vi.fn(async () => READ);
        const h = await harness(reader);
        const id = await h.upload("GX010001.MP4", EMBEDDED);
        await h.drain();
        expect(await h.asset(id)).toMatchObject({ status: "ready", hasGps: true });
        expect(reader).not.toHaveBeenCalled();
        expect(await h.overlayJobs(id)).toEqual([]);
    });

    it("prefers a GPS file, also one that arrives after the overlay was read", async () => {
        const reader = vi.fn(async () => READ);
        const h = await harness(reader);
        const early = await h.upload(FRONT, PLAIN, { batchId: BATCH });
        await h.upload("track.gpx", GPX, { batchId: BATCH });
        await h.drain();
        expect((await h.points(early))[0]?.lat).toBe(52.5);
        expect(reader).not.toHaveBeenCalled();

        const later = "22222222-2222-4222-8222-222222222222";
        const late = await h.upload("other.mp4", PLAIN, { batchId: later });
        await h.drain();
        expect(await h.points(late)).toEqual(READ);
        await h.upload("track.gpx", GPX, { batchId: later });
        await h.drain();
        expect((await h.points(late))[0]?.lat).toBe(52.5);
    });

    it("gives one capture a single track on its leading camera", async () => {
        const reader = vi.fn(async () => READ);
        const h = await harness(reader);
        const rear = await h.upload(REAR, PLAIN);
        const front = await h.upload(FRONT, PLAIN);
        await h.drain();
        expect(reader).toHaveBeenCalledTimes(1);
        expect(await h.asset(front)).toMatchObject({ hasGps: true, processingSteps: { gps: "done" } });
        expect(await h.asset(rear)).toMatchObject({ hasGps: false, processingSteps: { gps: "skipped" } });
    });

    it("drops the overlay track when another camera brings embedded GPS", async () => {
        const h = await harness(async () => READ);
        const front = await h.upload(FRONT, PLAIN);
        await h.drain();
        expect(await h.points(front)).toEqual(READ);
        const rear = await h.upload(REAR, EMBEDDED);
        await h.drain();
        expect((await h.asset(rear)).hasGps).toBe(true);
        expect((await h.asset(front)).hasGps).toBe(false);
        expect(await h.points(front)).toEqual([]);
    });

    it("keeps the overlay track when its GPS step runs again", async () => {
        const h = await harness(async () => READ);
        const id = await h.upload(FRONT, PLAIN);
        await h.drain();
        await h.queue(id, GPS_JOB);
        await h.drain();
        expect(await h.points(id)).toEqual(READ);
    });
});

describe("file GPS checked again by the overlay job", () => {
    it("does not read unchanged files of a capture again", async () => {
        const reader = vi.fn(async () => []);
        const h = await harness(reader);
        const front = await h.upload(FRONT, PLAIN, { batchId: BATCH });
        const rear = await h.upload(REAR, PLAIN, { batchId: BATCH });
        await h.runUntilOverlay([front, rear]);
        const reads = h.watchFileReads();
        await h.drain();
        expect(reads).toEqual([]);
        expect(reader).toHaveBeenCalledTimes(2);
        expect(await h.asset(rear)).toMatchObject({ status: "ready", processingSteps: { gps: "skipped" } });
    });

    it("takes a GPS file stored since the first read", async () => {
        const reader = vi.fn(async () => READ);
        const h = await harness(reader);
        const id = await h.upload(FRONT, PLAIN, { batchId: BATCH });
        await h.runUntilOverlay([id]);
        await h.store("track.gpx", GPX, { batchId: BATCH, status: "ready" });
        await h.drain();
        expect((await h.points(id))[0]?.lat).toBe(52.5);
        expect(reader).not.toHaveBeenCalled();
    });

    it("reads a file again that changed since the first read", async () => {
        const reader = vi.fn(async () => READ);
        const h = await harness(reader);
        const front = await h.upload(FRONT, PLAIN, { batchId: BATCH });
        const rear = await h.upload(REAR, PLAIN, { batchId: BATCH });
        await h.runUntilOverlay([front, rear]);
        await h.deps.storage.put(rear, await readFile(path.join(FIXTURES, EMBEDDED)), "video/mp4");
        const reads = h.watchFileReads();
        await h.drain();
        expect(reads).toContain(rear);
        expect(reads).not.toContain(front);
        expect(reader).not.toHaveBeenCalled();
        expect((await h.points(rear)).length).toBeGreaterThan(0);
    });

    it("reads files again after a restart", async () => {
        const h = await harness(async () => []);
        const id = await h.upload(FRONT, PLAIN, { batchId: BATCH });
        await h.runUntilOverlay([id]);
        h.deps.storage = { ...h.deps.storage };
        const reads = h.watchFileReads();
        await h.drain();
        expect(reads).toEqual([id]);
    });

    it("reads a file examined before the overlay reader existed", async () => {
        const h = await harness(async () => []);
        const id = await h.existing(FRONT, PLAIN, [], { batchId: BATCH });
        await backfillGps(h.deps);
        const reads = h.watchFileReads();
        await h.drain();
        expect(reads).toEqual([id]);
    });
});

describe("overlay GPS for existing recordings", () => {
    it("reads recordings without GPS once and leaves them where they are", async () => {
        const reader = vi.fn(async (input: { path: string }) => (input.path.endsWith(readable) ? READ : []));
        const h = await harness(reader);
        const readable = await h.existing(FRONT, PLAIN, [], { reviewStatus: "approved" });
        const blank = await h.existing("blank.mp4", PLAIN);
        const tracked = await h.existing("tracked.mp4", PLAIN, [{ lat: 52.5, lon: 13.4, t: 0 }]);

        await backfillGps(h.deps);
        expect((await h.asset(readable)).status).toBe("ready");
        await h.drain();
        expect(await h.asset(readable)).toMatchObject({ status: "ready", reviewStatus: "approved", hasGps: true });
        expect(await h.points(tracked)).toEqual([{ lat: 52.5, lon: 13.4, t: 0 }]);
        expect(await h.overlayJobs(tracked)).toEqual([]);
        expect(reader).toHaveBeenCalledTimes(2);

        await backfillGps(h.deps);
        await h.drain();
        expect(reader).toHaveBeenCalledTimes(2);
        expect(await h.overlayJobs(blank)).toHaveLength(1);
    });

    it("does not read again what processing already examined", async () => {
        const reader = vi.fn(async () => []);
        const h = await harness(reader);
        await h.upload(FRONT, PLAIN);
        await h.drain();
        await backfillGps(h.deps);
        await h.drain();
        expect(reader).toHaveBeenCalledTimes(1);
    });

    it("cuts a clip's track from the overlay track of its original", async () => {
        const reader = vi.fn(async () => [0, 1, 2, 3, 4, 5].map((t) => ({ lat: 48.1 + t * 0.0001, lon: 11.5, t })));
        const h = await harness(reader);
        const parent = await h.existing("parent.mp4", PLAIN, [], { recordedAt: "2026-06-01T12:00:00.000Z" });
        const clip = await h.existing("clip.mp4", PLAIN, [], {
            kind: "export",
            parentAssetId: parent,
            recordedAt: "2026-06-01T12:00:02.000Z",
            durationSec: 3,
        });
        await backfillGps(h.deps);
        await h.drain();
        expect(reader).toHaveBeenCalledTimes(1);
        expect((await h.points(clip))[0]).toMatchObject({ lat: 48.1002, t: 0 });
    });
});
