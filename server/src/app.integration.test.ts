import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { runDueJobs } from "./jobs.js";
import { createMemoryStore } from "./store/memory.js";
import type { ObjectStorage } from "./storage/s3.js";
import { createStoragePathConfig } from "./storage-path.js";

const objects = new Map<string, Uint8Array>();

function storage(): ObjectStorage {
    return {
        async ensureBucket() {},
        async createMultipart(key) {
            return { uploadId: `up:${key}` };
        },
        async presignPart(key, _uploadId, partNumber) {
            return `http://127.0.0.1:9000/${key}?part=${partNumber}`;
        },
        async listRemoteParts() {
            return [];
        },
        async completeMultipart(key) {
            objects.set(key, new Uint8Array(8));
        },
        async abortMultipart() {},
        async head(key) {
            const body = objects.get(key);
            return body ? { size: body.byteLength } : null;
        },
        async sha256() {
            return "abc";
        },
        async delete(key) {
            objects.delete(key);
        },
        async copy(from, to) {
            const body = objects.get(from);
            if (!body) throw new Error("missing");
            objects.set(to, body.slice());
        },
        async put(key, body) {
            objects.set(key, body);
        },
        async presignGet() {
            return "http://127.0.0.1:9/dashbase-probe";
        },
        async open(key) {
            const bytes = Buffer.from(objects.get(key) ?? new Uint8Array());
            return { body: new Blob([bytes]).stream(), contentLength: bytes.byteLength, status: 200 };
        },
    };
}

function deps(storageDir?: string): Deps {
    const env: Env = {
        databaseUrl: "postgres://unused",
        publicOrigin: "http://localhost:5173",
        cookieSecret: DEV_COOKIE_SECRET,
        cookieSecure: false,
        sessionTtlSec: 3600,
        exposeDevTokens: true,
        maxUploadBytes: 1024,
        trustProxy: false,
        s3Endpoint: "http://127.0.0.1:9000",
        s3Region: "us-east-1",
        s3Bucket: "dashbase",
        s3AccessKey: "key",
        s3SecretKey: "secret",
        port: 8787,
        worker: false,
        mailDir: null,
        staticDir: null,
        dataDir: null,
    };
    const store = createMemoryStore();
    let pathValue: string | null = storageDir ? path.resolve(storageDir) : null;
    return {
        env,
        store,
        storage: storage(),
        storagePath: createStoragePathConfig({
            load: async () => pathValue,
            save: async (absolutePath) => {
                pathValue = absolutePath;
                await store.putInstanceSetting("object_storage_path", absolutePath, "2026-06-01T12:00:00.000Z");
            },
            validate: async () => {},
            seedDefault: storageDir ? true : false,
            defaultPath: storageDir ? () => path.resolve(storageDir) : undefined,
        }),
        mailer: { async send() {} },
        now: () => new Date("2026-06-01T12:00:00.000Z"),
    };
}

async function readyDeps(): Promise<Deps> {
    const dir = await mkdtemp(path.join(tmpdir(), "dashbase-test-storage-"));
    return deps(dir);
}

function origin(headers: HeadersInit = {}): HeadersInit {
    return { origin: "http://localhost:5173", "content-type": "application/json", ...headers };
}

async function sessionCookie(app: ReturnType<typeof createApp>, email: string): Promise<string> {
    const registered = await app.request("/api/auth/register", {
        method: "POST",
        headers: origin(),
        body: JSON.stringify({ email, password: "long-password", displayName: "Ada" }),
    });
    const created = (await registered.json()) as { verificationUrl: string };
    const token = new URL(created.verificationUrl.replace("/cloud.html#/verify", "/verify")).searchParams.get("token");
    const hash = created.verificationUrl.split("token=")[1];
    await app.request("/api/auth/verify", {
        method: "POST",
        headers: origin(),
        body: JSON.stringify({ token: decodeURIComponent(hash ?? token ?? "") }),
    });
    const login = await app.request("/api/auth/login", {
        method: "POST",
        headers: origin(),
        body: JSON.stringify({ email, password: "long-password" }),
    });
    const setCookie = login.headers.get("set-cookie") ?? "";
    return setCookie.split(";")[0] ?? "";
}

describe("cloud API", () => {
    it("blocks uploads until a storage path is configured", async () => {
        const bag = deps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app, "pathless@example.com");
        const blocked = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "clip.mp4", contentType: "video/mp4", byteSize: 8 }),
        });
        expect(blocked.status).toBe(409);
        expect(await blocked.json()).toEqual({ error: "storage_path_required" });

        const dir = await mkdtemp(path.join(tmpdir(), "dashbase-test-storage-"));
        const saved = await app.request("/api/storage-path", {
            method: "PUT",
            headers: origin({ cookie }),
            body: JSON.stringify({ path: dir }),
        });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toMatchObject({ configured: true, path: path.resolve(dir) });

        const created = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "clip.mp4", contentType: "video/mp4", byteSize: 8 }),
        });
        expect(created.status).toBe(200);
    });

    it("registers, verifies, uploads and hides another user's asset", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app, "ada@example.com");
        const created = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "track.gpx", contentType: "application/gpx+xml", byteSize: 8 }),
        });
        expect(created.status).toBe(200);
        const upload = (await created.json()) as { uploadId: string; assetId: string };
        await app.request(`/api/uploads/${upload.uploadId}/parts`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ partNumber: 1, etag: "etag-1", size: 8 }),
        });
        const completed = await app.request(`/api/uploads/${upload.uploadId}/complete`, {
            method: "POST",
            headers: origin({ cookie }),
        });
        expect(completed.status).toBe(200);
        await runDueJobs(bag, 1);
        const own = await app.request(`/api/assets/${upload.assetId}`, { headers: origin({ cookie }) });
        expect(own.status).toBe(200);
        const body = (await own.json()) as { asset: { status: string; storageKey?: string } };
        expect(body.asset.status).toBe("ready");
        expect(body.asset.storageKey).toBeUndefined();

        const other = await sessionCookie(app, "bob@example.com");
        const hidden = await app.request(`/api/assets/${upload.assetId}`, { headers: origin({ cookie: other }) });
        expect(hidden.status).toBe(404);

        const shared = await app.request("/api/shares", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ assetId: upload.assetId, allowDownload: false }),
        });
        const share = (await shared.json()) as { token: string; share: { id: string } };
        const viewer = await app.request(`/api/public/shares/${share.token}`, { headers: origin() });
        expect(viewer.status).toBe(200);
        const view = (await viewer.json()) as { share: { assets: { filename: string }[] } };
        expect(view.share.assets[0]?.filename).toBe("track.gpx");
        expect(JSON.stringify(view)).not.toContain("ada@example.com");

        await app.request(`/api/shares/${share.share.id}`, { method: "DELETE", headers: origin({ cookie }) });
        const revoked = await app.request(`/api/public/shares/${share.token}`, { headers: origin() });
        expect(revoked.status).toBe(404);
    });

    it("rejects a file past the upload cap before creating storage", async () => {
        const bag = deps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app, "cara@example.com");
        const response = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "big.mp4", contentType: "video/mp4", byteSize: 5000 }),
        });
        expect(response.status).toBe(413);
    });

    it("approves a stream copy and then deletes the stored objects", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app, "nina@example.com");
        const created = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "clip.mp4", contentType: "video/mp4", byteSize: 8, batchId: "11111111-1111-4111-8111-111111111111" }),
        });
        const upload = (await created.json()) as { uploadId: string; assetId: string };
        await app.request(`/api/uploads/${upload.uploadId}/parts`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ partNumber: 1, etag: "etag-1", size: 8 }),
        });
        await app.request(`/api/uploads/${upload.uploadId}/complete`, {
            method: "POST",
            headers: origin({ cookie }),
        });
        await bag.store.updateAsset(upload.assetId, { status: "ready", durationSec: 12 }, "2026-06-01T12:00:00.000Z");
        const missing = await app.request(`/api/assets/${upload.assetId}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ startSec: 0, endSec: 12, overlay: { markers: [{ offsetSec: 1, text: "halt" }] } }),
        });
        expect(missing.status).toBe(400);
        const described = await app.request(`/api/assets/${upload.assetId}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ description: "Stadt" }),
        });
        expect(described.status).toBe(200);
        const approved = await app.request(`/api/assets/${upload.assetId}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({
                startSec: 0,
                endSec: 12,
                overlay: { markers: [{ offsetSec: 1, text: "halt" }] },
                points: [
                    { lat: 52.5, lon: 13.4, t: 0 },
                    { lat: 52.51, lon: 13.41, t: 5 },
                ],
            }),
        });
        expect(approved.status).toBe(200);
        const library = await app.request("/api/assets?surface=library", { headers: origin({ cookie }) });
        const libraryBody = (await library.json()) as {
            assets: { id: string; filename: string; kind: string; description: string; hasGps: boolean }[];
        };
        expect(libraryBody.assets.map((asset) => asset.kind)).toEqual(["export"]);
        expect(libraryBody.assets[0]?.description).toBe("Stadt");
        expect(libraryBody.assets[0]?.hasGps).toBe(true);
        const gps = await app.request(`/api/assets/${libraryBody.assets[0]!.id}/gps`, {
            headers: origin({ cookie }),
        });
        expect(gps.status).toBe(200);
        const gpsBody = (await gps.json()) as { points: { lat: number; lon: number; t: number }[] };
        expect(gpsBody.points).toEqual([
            { lat: 52.5, lon: 13.4, t: 0 },
            { lat: 52.51, lon: 13.41, t: 5 },
        ]);
        const patched = await app.request(`/api/assets/${libraryBody.assets[0]!.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({
                overlay: { markers: [{ offsetSec: 2.5, text: "Hinweis" }] },
            }),
        });
        expect(patched.status).toBe(200);
        const patchedBody = (await patched.json()) as {
            asset: { overlay: { markers: { offsetSec: number; text: string }[] } };
        };
        expect(patchedBody.asset.overlay.markers).toEqual([{ offsetSec: 2.5, text: "Hinweis" }]);
        const pending = await app.request("/api/assets?surface=pending", { headers: origin({ cookie }) });
        const pendingBody = (await pending.json()) as { assets: unknown[] };
        expect(pendingBody.assets).toEqual([]);
        const removed = await app.request(`/api/assets/${upload.assetId}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(removed.status).toBe(200);
        const after = await app.request("/api/assets?surface=library", { headers: origin({ cookie }) });
        const afterBody = (await after.json()) as { assets: unknown[] };
        expect(afterBody.assets).toEqual([]);
        const saved = await app.request("/api/me/settings", {
            method: "PUT",
            headers: origin({ cookie }),
            body: JSON.stringify({ document: { "everydashcam:units": "metric" } }),
        });
        expect(saved.status).toBe(200);
        const settings = await app.request("/api/me/settings", { headers: origin({ cookie }) });
        const document = (await settings.json()) as { document: Record<string, string> };
        expect(document.document["everydashcam:units"]).toBe("metric");
    });

    it("rejects a cross-site mutation", async () => {
        const app = createApp(deps());
        const response = await app.request("/api/auth/login", {
            method: "POST",
            headers: { origin: "https://evil.example", "content-type": "application/json" },
            body: JSON.stringify({ email: "a@b.co", password: "long-password" }),
        });
        expect(response.status).toBe(403);
    });
});
