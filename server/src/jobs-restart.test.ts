import { afterEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import {
    _resetForTests,
    beginJobShutdown,
    JOB_STALE_MS,
    requeueInterruptedJobs,
    runDueJobs,
    WORKER_ID,
} from "./jobs.js";
import { createMemoryStore } from "./store/memory.js";
import type { ObjectStorage } from "./storage/s3.js";
import { createStoragePathConfig } from "./storage-path.js";
import type { PlateReader } from "./plates/types.js";

afterEach(() => {
    vi.useRealTimers();
    _resetForTests();
});

describe("job restart", () => {
    it("requeues a running job on shutdown without waiting for the stale window", async () => {
        const hanging = hangingPlates();
        const store = createMemoryStore();
        const bag = await readyPlateJob(store, hanging.reader);
        const running = runDueJobs(bag, 1);
        await hanging.started;
        expect((await jobsOf(store))[0]?.status).toBe("running");

        beginJobShutdown();
        expect(await requeueInterruptedJobs(bag)).toBe(1);
        expect((await jobsOf(store))[0]).toMatchObject({ status: "queued", lockedAt: null, lockedBy: null });

        hanging.release();
        await running;
        expect((await jobsOf(store))[0]?.status).toBe("queued");
        expect(await store.claimJob("worker-b", bag.now().toISOString())).toMatchObject({ kind: "plates" });
    });

    it("does not restart a job that already finished", async () => {
        const store = createMemoryStore();
        const bag = await readyPlateJob(store, { readOriginal: async () => [] });
        expect(await runDueJobs(bag, 1)).toBe(1);
        expect((await jobsOf(store))[0]?.status).toBe("succeeded");

        beginJobShutdown();
        expect(await requeueInterruptedJobs(bag)).toBe(0);
        expect((await jobsOf(store))[0]?.status).toBe("succeeded");
        _resetForTests();
        expect(await runDueJobs(bag, 1)).toBe(0);
        expect((await jobsOf(store))[0]?.status).toBe("succeeded");
    });

    it("reclaims a leftover running job at startup", async () => {
        const store = createMemoryStore();
        const at = "2026-06-01T12:00:00.000Z";
        await seedAsset(store, at);
        await store.enqueueJob(plateJob(at));
        const claimed = await store.claimJob(WORKER_ID, at);
        expect(claimed?.status).toBe("running");

        const bag = deps(store, { readOriginal: async () => [] }, () => new Date(at));
        expect(await requeueInterruptedJobs(bag)).toBe(1);
        expect((await jobsOf(store))[0]).toMatchObject({ status: "queued", lockedBy: null });
        expect(await runDueJobs(bag, 1)).toBe(1);
        expect((await jobsOf(store))[0]?.status).toBe("succeeded");
    });

    it("keeps the stale timeout for a crash that never released the lock", async () => {
        const store = createMemoryStore();
        await store.enqueueJob(plateJob("2026-06-01T12:00:00.000Z"));
        const first = await store.claimJob(WORKER_ID, "2026-06-01T12:00:00.000Z");
        expect(first?.kind).toBe("plates");
        const beforeStale = new Date(Date.parse("2026-06-01T12:00:00.000Z") + JOB_STALE_MS - 1).toISOString();
        const beforeStaleBefore = new Date(Date.parse(beforeStale) - JOB_STALE_MS).toISOString();
        expect(await store.requeueStaleJobs(beforeStale, beforeStaleBefore)).toBe(0);
        expect(await store.claimJob("worker-b", beforeStale)).toBeNull();
        const later = new Date(Date.parse("2026-06-01T12:00:00.000Z") + JOB_STALE_MS).toISOString();
        const laterStaleBefore = new Date(Date.parse(later) - JOB_STALE_MS).toISOString();
        expect(await store.requeueStaleJobs(later, laterStaleBefore)).toBe(1);
        expect(await store.claimJob("worker-b", later)).toMatchObject({ id: first?.id });
    });

    it("does not claim another job after shutdown starts", async () => {
        const hanging = hangingPlates();
        const store = createMemoryStore();
        const bag = await readyPlateJob(store, hanging.reader);
        await seedSecondAsset(store, bag.now().toISOString());

        const running = runDueJobs(bag, 2);
        await hanging.started;
        await store.enqueueJob({
            ...plateJob(bag.now().toISOString()),
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            assetId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        });
        beginJobShutdown();
        await requeueInterruptedJobs(bag);
        hanging.release();
        await running;

        const jobs = await jobsOf(store);
        expect(jobs.filter((job) => job.status === "queued")).toHaveLength(2);
        expect(jobs.some((job) => job.status === "running")).toBe(false);
    });
});

async function jobsOf(store: ReturnType<typeof createMemoryStore>) {
    return store.listJobsForAssets(["cccccccc-cccc-4ccc-8ccc-cccccccccccc", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"]);
}

function hangingPlates() {
    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
        markStarted = resolve;
    });
    const reader: PlateReader = {
        readOriginal: () =>
            new Promise((resolve) => {
                markStarted?.();
                release = () => resolve([]);
            }),
    };
    return {
        reader,
        started,
        release() {
            release?.();
        },
    };
}

async function readyPlateJob(store: ReturnType<typeof createMemoryStore>, plates: PlateReader): Promise<Deps> {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const bag = deps(store, plates, () => now);
    await seedAsset(store, now.toISOString());
    await store.enqueueJob(plateJob(now.toISOString()));
    return bag;
}

async function seedAsset(store: ReturnType<typeof createMemoryStore>, at: string) {
    await store.insertUser({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        email: "admin@example.com",
        username: "operator",
        isOperator: true,
        passwordHash: "hash",
        displayName: "Operator",
        createdAt: at,
    });
    await insertReadyVideo(store, at, "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "clip.mp4");
}

async function seedSecondAsset(store: ReturnType<typeof createMemoryStore>, at: string) {
    await insertReadyVideo(store, at, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "clip-b.mp4");
}

async function insertReadyVideo(
    store: ReturnType<typeof createMemoryStore>,
    at: string,
    assetId: string,
    filename: string,
) {
    await store.insertAsset({
        id: assetId,
        userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        kind: "original",
        filename,
        contentType: "video/mp4",
        byteSize: 8,
        storageKey: `${assetId}.mp4`,
        createdAt: at,
    });
    await store.updateAsset(assetId, { status: "ready", durationSec: 2, width: 640, height: 360 }, at);
}

function plateJob(at: string) {
    return {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        assetId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        kind: "plates",
        status: "queued" as const,
        attempts: 0,
        maxAttempts: 3,
        runAfter: at,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        payload: {},
    };
}

function deps(store: ReturnType<typeof createMemoryStore>, plates: PlateReader, now: () => Date): Deps {
    const env: Env = {
        databaseUrl: "postgres://unused",
        publicOrigin: "http://localhost:5173",
        cookieSecret: DEV_COOKIE_SECRET,
        cookieSecure: false,
        sessionTtlSec: 3600,
        maxUploadBytes: 1024,
        trustProxy: false,
        s3Endpoint: "http://127.0.0.1:9000",
        s3Region: "us-east-1",
        s3Bucket: "dashbase",
        s3AccessKey: "key",
        s3SecretKey: "secret",
        port: 8787,
        worker: false,
        staticDir: null,
        dataDir: null,
    };
    return {
        env,
        store,
        storage: storage(),
        storagePath: createStoragePathConfig({
            load: async () => "/tmp/dashbase-plates",
            save: async () => {},
            validate: async () => {},
            seedDefault: true,
            defaultPath: () => "/tmp/dashbase-plates",
        }),
        now,
        plates,
    };
}

function storage(): ObjectStorage {
    return {
        async ensureBucket() {},
        async createMultipart(key) {
            return { uploadId: `up:${key}` };
        },
        async presignPart() {
            return "http://127.0.0.1:9000/part";
        },
        async listRemoteParts() {
            return [];
        },
        async completeMultipart() {},
        async abortMultipart() {},
        async head() {
            return { size: 8 };
        },
        async sha256() {
            return "plate-hash";
        },
        async delete() {},
        async copy() {},
        async put() {},
        async presignGet() {
            return "http://127.0.0.1:9/dashbase-probe";
        },
        async open() {
            return { body: new Blob([new Uint8Array()]).stream(), contentLength: 0, status: 200 };
        },
        async localPath(key) {
            return `/tmp/${key}`;
        },
    };
}
