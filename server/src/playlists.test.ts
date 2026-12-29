import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { createMemoryStore } from "./store/memory.js";
import { createStoragePathConfig } from "./storage-path.js";

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "long-password";
const OTHER_USER = "11111111-1111-4111-8111-111111111111";
const OTHER_PLAYLIST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MISSING_PLAYLIST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VIDEO_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AT = "2026-06-01T12:00:00.000Z";

function storage() {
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
        async head() {
            return { size: 8 };
        },
        async sha256() {
            return "x";
        },
        async delete() {},
        async copy() {},
        async put() {},
        async presignGet() {
            return "http://127.0.0.1:9/dashbase-probe";
        },
        async open() {
            const bytes = Buffer.from(new Uint8Array(8));
            return { body: new Blob([bytes]).stream(), contentLength: bytes.byteLength, status: 200 as const };
        },
    };
}

async function readyDeps(): Promise<Deps> {
    const storageDir = await mkdtemp(path.join(tmpdir(), "dashbase-playlists-"));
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
            seedDefault: true,
            defaultPath: () => path.resolve(storageDir),
        }),
        now: () => new Date(AT),
    };
}

function origin(headers: HeadersInit = {}): HeadersInit {
    return { origin: "http://localhost:5173", "content-type": "application/json", ...headers };
}

async function sessionCookie(app: ReturnType<typeof createApp>): Promise<string> {
    const setup = await app.request("/api/setup", {
        method: "POST",
        headers: origin(),
        body: JSON.stringify({ email: ADMIN_EMAIL, username: "operator", password: ADMIN_PASSWORD }),
    });
    expect(setup.status).toBe(200);
    return (setup.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("playlist deletion", () => {
    it("removes an owned playlist and its share link while the video stays", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const me = (await (await app.request("/api/me", { headers: origin({ cookie }) })).json()) as { id: string };

        const created = await app.request("/api/collections", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ name: "Alps" }),
        });
        expect(created.status).toBe(200);
        const playlist = ((await created.json()) as { collection: { id: string } }).collection;

        await bag.store.insertAsset({
            id: VIDEO_ID,
            userId: me.id,
            kind: "original",
            filename: "clip.mp4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: "k/clip",
            createdAt: AT,
        });
        await bag.store.updateAsset(
            VIDEO_ID,
            { status: "ready", reviewStatus: "approved", visibility: "unlisted" },
            AT,
        );
        const added = await app.request(`/api/collections/${playlist.id}/assets`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ assetId: VIDEO_ID }),
        });
        expect(added.status).toBe(200);

        const shared = await app.request(`/api/collections/${playlist.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ visibility: "unlisted" }),
        });
        expect(shared.status).toBe(200);
        const publicBefore = await app.request(`/api/public/playlists/${playlist.id}`, { headers: origin() });
        expect(publicBefore.status).toBe(200);
        expect(((await publicBefore.json()) as { videos: { id: string }[] }).videos.map((item) => item.id)).toEqual([
            VIDEO_ID,
        ]);

        const deleted = await app.request(`/api/collections/${playlist.id}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(deleted.status).toBe(200);
        expect(await deleted.json()).toEqual({ ok: true });

        const listed = await app.request("/api/collections", { headers: origin({ cookie }) });
        expect(((await listed.json()) as { collections: unknown[] }).collections).toEqual([]);
        const gone = await app.request(`/api/collections/${playlist.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ name: "Alps" }),
        });
        expect(gone.status).toBe(404);
        expect(await gone.json()).toEqual({ error: "not_found" });

        const publicAfter = await app.request(`/api/public/playlists/${playlist.id}`, { headers: origin() });
        expect(publicAfter.status).toBe(404);
        expect(await publicAfter.json()).toEqual({ error: "not_found" });

        const video = await app.request(`/api/assets/${VIDEO_ID}`, { headers: origin({ cookie }) });
        expect(video.status).toBe(200);
        expect(((await video.json()) as { asset: { id: string; collectionIds: string[] } }).asset).toMatchObject({
            id: VIDEO_ID,
            collectionIds: [],
        });
        const library = await app.request("/api/assets?surface=library", { headers: origin({ cookie }) });
        expect(((await library.json()) as { assets: { id: string }[] }).assets.map((item) => item.id)).toEqual([
            VIDEO_ID,
        ]);

        const again = await app.request(`/api/collections/${playlist.id}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(again.status).toBe(404);
        expect(await again.json()).toEqual({ error: "not_found" });
    });

    it("returns not found for a missing or foreign playlist", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);

        await bag.store.insertUser({
            id: OTHER_USER,
            email: "other@example.com",
            username: null,
            isOperator: false,
            passwordHash: "x",
            displayName: "Other",
            createdAt: AT,
        });
        await bag.store.insertCollection({
            id: OTHER_PLAYLIST,
            userId: OTHER_USER,
            name: "Secret",
            visibility: "unlisted",
            createdAt: AT,
        });

        const foreign = await app.request(`/api/collections/${OTHER_PLAYLIST}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(foreign.status).toBe(404);
        expect(await foreign.json()).toEqual({ error: "not_found" });
        expect(await bag.store.getCollection(OTHER_USER, OTHER_PLAYLIST)).toMatchObject({ name: "Secret" });

        const missing = await app.request(`/api/collections/${MISSING_PLAYLIST}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(missing.status).toBe(404);
        expect(await missing.json()).toEqual({ error: "not_found" });

        const anonymous = await app.request(`/api/collections/${OTHER_PLAYLIST}`, {
            method: "DELETE",
            headers: origin(),
        });
        expect(anonymous.status).toBe(401);
        expect(await bag.store.getCollection(OTHER_USER, OTHER_PLAYLIST)).toMatchObject({ name: "Secret" });
    });
});
