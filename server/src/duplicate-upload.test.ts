import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { createMemoryStore } from "./store/memory.js";
import { createFsStorage } from "./storage/fs.js";
import { createStoragePathConfig } from "./storage-path.js";

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "long-password";
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/testdata");
const CLIP = path.join(FIXTURES, "no-gps-h264/clip-no-gps.mp4");
const FRONT = path.join(FIXTURES, "70mai-multichannel/Normal/Front/NO20260101-120000-000001F.MP4");
const REAR = path.join(FIXTURES, "70mai-multichannel/Normal/Back/NO20260101-120000-000001B.MP4");

function origin(headers: HeadersInit = {}): HeadersInit {
    return { origin: "http://localhost:5173", ...headers };
}

async function readyDeps(): Promise<Deps> {
    const dir = await mkdtemp(path.join(tmpdir(), "dashbase-dup-"));
    const env: Env = {
        databaseUrl: "postgres://unused",
        publicOrigin: "http://localhost:5173",
        cookieSecret: DEV_COOKIE_SECRET,
        cookieSecure: false,
        sessionTtlSec: 3600,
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
    const store = createMemoryStore();
    let pathValue: string | null = dir;
    const storagePath = createStoragePathConfig({
        load: async () => pathValue,
        save: async (absolutePath) => {
            pathValue = absolutePath;
        },
        validate: async () => {},
        seedDefault: true,
        defaultPath: () => dir,
    });
    return {
        env,
        store,
        storage: createFsStorage(() => storagePath.get()),
        storagePath,
        now: () => new Date("2026-06-01T12:00:00.000Z"),
    };
}

async function sessionCookie(app: ReturnType<typeof createApp>): Promise<string> {
    const setup = await app.request("/api/setup", {
        method: "POST",
        headers: origin({ "content-type": "application/json" }),
        body: JSON.stringify({ email: ADMIN_EMAIL, username: "operator", password: ADMIN_PASSWORD }),
    });
    expect(setup.status).toBe(200);
    return (setup.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function sendBytes(
    app: ReturnType<typeof createApp>,
    cookie: string,
    filename: string,
    bytes: Uint8Array,
): Promise<{ assetId: string; uploadId: string }> {
    const created = await app.request("/api/uploads", {
        method: "POST",
        headers: origin({ cookie, "content-type": "application/json" }),
        body: JSON.stringify({
            filename,
            contentType: "video/mp4",
            byteSize: bytes.byteLength,
            kind: "original",
        }),
    });
    expect(created.status).toBe(200);
    const upload = (await created.json()) as { uploadId: string; assetId: string };
    const put = await app.request(`/api/uploads/${upload.uploadId}/part-data/1`, {
        method: "PUT",
        headers: origin({ cookie }),
        body: Buffer.from(bytes),
    });
    expect(put.status).toBe(200);
    const part = (await put.json()) as { etag: string };
    const saved = await app.request(`/api/uploads/${upload.uploadId}/parts`, {
        method: "POST",
        headers: origin({ cookie, "content-type": "application/json" }),
        body: JSON.stringify({ partNumber: 1, etag: part.etag, size: bytes.byteLength }),
    });
    expect(saved.status).toBe(200);
    return upload;
}

async function completeUpload(
    app: ReturnType<typeof createApp>,
    cookie: string,
    upload: { assetId: string; uploadId: string },
): Promise<{ status: number; assetId: string; uploadId: string; body: unknown }> {
    const completed = await app.request(`/api/uploads/${upload.uploadId}/complete`, {
        method: "POST",
        headers: origin({ cookie, "content-type": "application/json" }),
        body: "{}",
    });
    return {
        status: completed.status,
        assetId: upload.assetId,
        uploadId: upload.uploadId,
        body: await completed.json(),
    };
}

async function uploadBytes(
    app: ReturnType<typeof createApp>,
    cookie: string,
    filename: string,
    bytes: Uint8Array,
): Promise<{ status: number; assetId: string; uploadId: string; body: unknown }> {
    return completeUpload(app, cookie, await sendBytes(app, cookie, filename, bytes));
}

async function originalIds(app: ReturnType<typeof createApp>, cookie: string): Promise<string[]> {
    const response = await app.request("/api/assets?kind=original", { headers: origin({ cookie }) });
    const body = (await response.json()) as { assets: { id: string }[] };
    return body.assets.map((asset) => asset.id);
}

describe("duplicate uploads", () => {
    it("keeps one original when the same bytes arrive twice", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const bytes = new Uint8Array(await readFile(CLIP));
        const first = await uploadBytes(app, cookie, "clip-no-gps.mp4", bytes);
        expect(first.status).toBe(200);
        expect((await bag.store.getAssetById(first.assetId))?.sha256).toMatch(/^[a-f0-9]{64}$/);
        const second = await uploadBytes(app, cookie, "copy-of-clip.mp4", bytes);
        expect(second.status).toBe(409);
        expect(second.body).toEqual({ error: "duplicate_asset" });
        expect(await originalIds(app, cookie)).toEqual([first.assetId]);
        expect(await bag.store.getAssetById(second.assetId)).toBeNull();
    });

    it("keeps one original when copies of the same bytes complete at the same time", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const bytes = new Uint8Array(await readFile(CLIP));
        const sent = await Promise.all(
            [1, 2, 3, 4, 5].map((copy) => sendBytes(app, cookie, `copy-${copy}.mp4`, bytes)),
        );
        // Every copy has its hash before any of them is committed.
        const hash = bag.storage.sha256.bind(bag.storage);
        let hashed = 0;
        let release = (): void => undefined;
        const allHashed = new Promise<void>((resolve) => {
            release = resolve;
        });
        bag.storage.sha256 = async (key) => {
            const sha256 = await hash(key);
            hashed += 1;
            if (hashed === sent.length) release();
            await allHashed;
            return sha256;
        };
        const results = await Promise.all(sent.map((upload) => completeUpload(app, cookie, upload)));
        expect(results.map((result) => result.status).sort()).toEqual([200, 409, 409, 409, 409]);
        const kept = results.find((result) => result.status === 200)!;
        expect(await originalIds(app, cookie)).toEqual([kept.assetId]);
        expect((await bag.store.getAssetById(kept.assetId))?.sha256).toMatch(/^[a-f0-9]{64}$/);
        for (const result of results) {
            if (result !== kept) expect(result.body).toEqual({ error: "duplicate_asset" });
        }
    });

    it("keeps two originals when the name matches and the bytes differ", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const firstBytes = new Uint8Array(await readFile(CLIP));
        const secondBytes = new Uint8Array(firstBytes);
        secondBytes[secondBytes.length - 1] = (secondBytes[secondBytes.length - 1] ?? 0) ^ 0xff;
        const first = await uploadBytes(app, cookie, "clip-no-gps.mp4", firstBytes);
        const second = await uploadBytes(app, cookie, "clip-no-gps.mp4", secondBytes);
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect((await originalIds(app, cookie)).sort()).toEqual([first.assetId, second.assetId].sort());
    });

    it("keeps front and rear of one capture as two originals", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const front = await uploadBytes(app, cookie, "2026_0601_120000_F.MP4", new Uint8Array(await readFile(FRONT)));
        const rear = await uploadBytes(app, cookie, "2026_0601_120000_R.MP4", new Uint8Array(await readFile(REAR)));
        expect(front.status).toBe(200);
        expect(rear.status).toBe(200);
        expect((await originalIds(app, cookie)).sort()).toEqual([front.assetId, rear.assetId].sort());
        const at = bag.now().toISOString();
        await bag.store.updateAsset(front.assetId, { status: "ready", channel: "front" }, at);
        await bag.store.updateAsset(rear.assetId, { status: "ready", channel: "rear" }, at);
        const grouped = await app.request("/api/assets?surface=pending", { headers: origin({ cookie }) });
        const groupBody = (await grouped.json()) as { assets: { id: string }[] };
        expect(groupBody.assets).toHaveLength(1);
        expect((await originalIds(app, cookie)).sort()).toEqual([front.assetId, rear.assetId].sort());
    });

    it("lets an interrupted open upload finish instead of treating it as a stored copy", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const bytes = new Uint8Array(await readFile(CLIP));
        const created = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie, "content-type": "application/json" }),
            body: JSON.stringify({
                filename: "clip-no-gps.mp4",
                contentType: "video/mp4",
                byteSize: bytes.byteLength,
            }),
        });
        const upload = (await created.json()) as { uploadId: string; assetId: string };
        const open = await app.request("/api/uploads", { headers: origin({ cookie }) });
        const openBody = (await open.json()) as { uploads: { uploadId: string; filename: string; byteSize: number }[] };
        expect(openBody.uploads).toEqual([
            expect.objectContaining({
                uploadId: upload.uploadId,
                filename: "clip-no-gps.mp4",
                byteSize: bytes.byteLength,
            }),
        ]);
        const put = await app.request(`/api/uploads/${upload.uploadId}/part-data/1`, {
            method: "PUT",
            headers: origin({ cookie }),
            body: Buffer.from(bytes),
        });
        const part = (await put.json()) as { etag: string };
        await app.request(`/api/uploads/${upload.uploadId}/parts`, {
            method: "POST",
            headers: origin({ cookie, "content-type": "application/json" }),
            body: JSON.stringify({ partNumber: 1, etag: part.etag, size: bytes.byteLength }),
        });
        const completed = await app.request(`/api/uploads/${upload.uploadId}/complete`, {
            method: "POST",
            headers: origin({ cookie, "content-type": "application/json" }),
            body: "{}",
        });
        expect(completed.status).toBe(200);
        expect(await originalIds(app, cookie)).toEqual([upload.assetId]);
    });

    it("accepts the same bytes again after the stored original is removed", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const bytes = new Uint8Array(await readFile(CLIP));
        const first = await uploadBytes(app, cookie, "clip-no-gps.mp4", bytes);
        expect(first.status).toBe(200);
        const removed = await app.request(`/api/assets/${first.assetId}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(removed.status).toBe(200);
        const again = await uploadBytes(app, cookie, "clip-no-gps.mp4", bytes);
        expect(again.status).toBe(200);
        expect(await originalIds(app, cookie)).toEqual([again.assetId]);
    });
});
