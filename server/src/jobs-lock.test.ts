import { afterEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { JOB_LOCK_HEARTBEAT_MS, JOB_STALE_MS, runDueJobs } from "./jobs.js";
import { createMemoryStore } from "./store/memory.js";
import type { ObjectStorage } from "./storage/s3.js";
import { createStoragePathConfig } from "./storage-path.js";
import type { PlateReader } from "./plates/types.js";

afterEach(() => {
    vi.useRealTimers();
});

describe("plate job lock", () => {
    it("lets a stale running plate job be claimed again", async () => {
        const store = createMemoryStore();
        await store.enqueueJob(plateJob("2026-06-01T12:00:00.000Z"));
        const first = await store.claimJob("worker-a", "2026-06-01T12:00:00.000Z");
        expect(first?.kind).toBe("plates");
        const later = new Date(Date.parse("2026-06-01T12:00:00.000Z") + JOB_STALE_MS).toISOString();
        await store.requeueStaleJobs(later, later);
        const second = await store.claimJob("worker-b", later);
        expect(second?.id).toBe(first?.id);
    });

    it("keeps a long plate scan from being claimed twice", async () => {
        vi.useFakeTimers();
        let now = new Date("2026-06-01T12:00:00.000Z");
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
        const store = createMemoryStore();
        const bag = deps(store, reader, () => now);
        await store.insertUser({
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            email: "admin@example.com",
            username: "operator",
            isOperator: true,
            passwordHash: "hash",
            displayName: "Operator",
            createdAt: now.toISOString(),
        });
        await store.insertAsset({
            id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            kind: "original",
            filename: "clip.mp4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: "clip.mp4",
            createdAt: now.toISOString(),
        });
        await store.updateAsset(
            "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            { status: "ready", durationSec: 2, width: 640, height: 360 },
            now.toISOString(),
        );
        await store.enqueueJob(plateJob(now.toISOString()));
        const running = runDueJobs(bag, 1);
        await started;
        const steps = Math.ceil(JOB_STALE_MS / JOB_LOCK_HEARTBEAT_MS) + 1;
        for (let i = 0; i < steps; i += 1) {
            now = new Date(now.getTime() + JOB_LOCK_HEARTBEAT_MS);
            await vi.advanceTimersByTimeAsync(JOB_LOCK_HEARTBEAT_MS);
        }
        const staleBefore = new Date(now.getTime() - JOB_STALE_MS).toISOString();
        expect(await store.requeueStaleJobs(now.toISOString(), staleBefore)).toBe(0);
        expect(await store.claimJob("worker-b", now.toISOString())).toBeNull();
        release?.();
        await running;
        expect(await store.claimJob("worker-b", now.toISOString())).toBeNull();
    });
});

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
