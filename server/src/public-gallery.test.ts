import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import type { Deps } from "./deps.js";
import { createMemoryStore } from "./store/memory.js";
import { createStoragePathConfig } from "./storage-path.js";

function storage() {
    const objects = new Map<string, Uint8Array>();
    return {
        async ensureBucket() {},
        async createMultipart() {
            return { uploadId: "u1" };
        },
        async presignPart() {
            return "fs://part";
        },
        async listRemoteParts() {
            return [];
        },
        async completeMultipart() {},
        async abortMultipart() {},
        async head(key: string) {
            const body = objects.get(key);
            return body ? { size: body.byteLength } : null;
        },
        async sha256() {
            return "x";
        },
        async delete(key: string) {
            objects.delete(key);
        },
        async copy() {},
        async put(key: string, body: Uint8Array) {
            objects.set(key, body);
        },
        async presignGet(key: string) {
            return `/api/storage-objects/${encodeURIComponent(key)}`;
        },
        async open(key: string) {
            const body = objects.get(key) ?? new Uint8Array();
            return {
                body: new ReadableStream({
                    start(controller) {
                        controller.enqueue(body);
                        controller.close();
                    },
                }),
                contentLength: body.byteLength,
                status: 200 as const,
            };
        },
    };
}

async function readyDeps(): Promise<Deps> {
    const storageDir = await mkdtemp(path.join(tmpdir(), "dashbase-public-"));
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
    const store = createMemoryStore();
    await store.insertUser({
        id: "11111111-1111-4111-8111-111111111111",
        email: "admin@example.com",
        username: "admin",
        isOperator: true,
        passwordHash: "x",
        displayName: "Admin",
        createdAt: "2026-05-01T10:00:00.000Z",
    });
    let pathValue: string | null = path.resolve(storageDir);
    return {
        env,
        store,
        storage: storage(),
        storagePath: createStoragePathConfig({
            load: async () => pathValue,
            save: async (absolutePath) => {
                pathValue = absolutePath;
            },
            validate: async () => {},
            seedDefault: false,
        }),
        now: () => new Date("2026-06-01T12:00:00.000Z"),
    };
}

function origin(): HeadersInit {
    return { origin: "http://localhost:5173" };
}

describe("public gallery", () => {
    it("lists only public ready videos and allows unlisted by id", async () => {
        const deps = await readyDeps();
        const userId = "22222222-2222-4222-8222-222222222222";
        const publicId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const unlistedId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const privateId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        const at = "2026-05-01T10:00:00.000Z";

        for (const [id, visibility] of [
            [publicId, "public"],
            [unlistedId, "unlisted"],
            [privateId, "private"],
        ] as const) {
            await deps.store.insertAsset({
                id,
                userId,
                kind: "original",
                filename: `${visibility}.mp4`,
                contentType: "video/mp4",
                byteSize: 8,
                storageKey: `k/${visibility}`,
                createdAt: at,
            });
            await deps.store.updateAsset(
                id,
                {
                    status: "ready",
                    reviewStatus: "approved",
                    visibility,
                    description: visibility === "public" ? "Title\n\nBody" : "",
                    recordedAt: at,
                },
                at,
            );
        }

        const app = createApp(deps);
        const gallery = await app.request("/api/public/gallery", { headers: origin() });
        expect(gallery.status).toBe(200);
        const body = (await gallery.json()) as { videos: { id: string; title: string }[] };
        expect(body.videos.map((item) => item.id)).toEqual([publicId]);
        expect(body.videos[0]?.title).toBe("Title");

        expect((await app.request(`/api/public/videos/${unlistedId}`, { headers: origin() })).status).toBe(200);
        expect((await app.request(`/api/public/videos/${privateId}`, { headers: origin() })).status).toBe(404);
    });
});
