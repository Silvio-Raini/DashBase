import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureAdminUser } from "./admin-user.js";
import { createApp } from "./app.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { backfillGps, runDueJobs } from "./jobs.js";
import { createMemoryStore } from "./store/memory.js";
import type { ObjectStorage } from "./storage/s3.js";
import { createStoragePathConfig } from "./storage-path.js";

const objects = new Map<string, Uint8Array>();
const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "long-password";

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
        adminEmail: ADMIN_EMAIL,
        adminPassword: ADMIN_PASSWORD,
        adminDisplayName: "Admin",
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

async function sessionCookie(bag: Deps, app: ReturnType<typeof createApp>): Promise<string> {
    await ensureAdminUser(bag.store, bag.env, bag.now());
    const login = await app.request("/api/auth/login", {
        method: "POST",
        headers: origin(),
        body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    return setCookie.split(";")[0] ?? "";
}

describe("cloud API", () => {
    it("blocks uploads until a storage path is configured", async () => {
        const bag = deps();
        const app = createApp(bag);
        const cookie = await sessionCookie(bag, app);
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

    it("logs in from env credentials, uploads and hides a foreign asset", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(bag, app);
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

        const foreignId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        await bag.store.insertUser({
            id: "11111111-1111-4111-8111-111111111111",
            email: "other@example.com",
            passwordHash: "x",
            displayName: "Other",
            createdAt: "2026-06-01T12:00:00.000Z",
        });
        await bag.store.insertAsset({
            id: foreignId,
            userId: "11111111-1111-4111-8111-111111111111",
            kind: "original",
            filename: "secret.mp4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: "k/secret",
            createdAt: "2026-06-01T12:00:00.000Z",
        });
        const hidden = await app.request(`/api/assets/${foreignId}`, { headers: origin({ cookie }) });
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
        expect(JSON.stringify(view)).not.toContain(ADMIN_EMAIL);

        await app.request(`/api/shares/${share.share.id}`, { method: "DELETE", headers: origin({ cookie }) });
        const revoked = await app.request(`/api/public/shares/${share.token}`, { headers: origin() });
        expect(revoked.status).toBe(404);
    });

    it("rejects a file past the upload cap before creating storage", async () => {
        const bag = deps();
        const app = createApp(bag);
        const cookie = await sessionCookie(bag, app);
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
        const cookie = await sessionCookie(bag, app);
        const created = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({
                filename: "clip.mp4",
                contentType: "video/mp4",
                byteSize: 8,
                batchId: "11111111-1111-4111-8111-111111111111",
            }),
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
        const exported = await bag.store.getAssetById(libraryBody.assets[0]!.id);
        expect(exported?.status).toBe("processing");
        // The upload's ingest job would probe media; only the render job matters here.
        const ingest = await bag.store.claimJob("test", "2100-01-01T00:00:00.000Z");
        expect(ingest?.kind).toBe("ingest");
        await bag.store.finishJob(ingest!.id, "2100-01-01T00:00:00.000Z");
        await runDueJobs(bag, 5);
        const rendered = await bag.store.getAssetById(libraryBody.assets[0]!.id);
        expect(rendered?.status).toBe("ready");
        expect(rendered?.byteSize).toBe(8);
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

    it("rejects register and forgot routes", async () => {
        const app = createApp(deps());
        expect(
            (await app.request("/api/auth/register", { method: "POST", headers: origin(), body: "{}" })).status,
        ).toBe(404);
        expect((await app.request("/api/auth/forgot", { method: "POST", headers: origin(), body: "{}" })).status).toBe(
            404,
        );
        expect((await app.request("/api/auth/verify", { method: "POST", headers: origin(), body: "{}" })).status).toBe(
            404,
        );
    });

    it("rejects a cross-site mutation", async () => {
        const app = createApp(deps());
        const response = await app.request("/api/auth/login", {
            method: "POST",
            headers: { origin: "https://evil.example", "content-type": "application/json" },
            body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
        });
        expect(response.status).toBe(403);
    });

    it("gives a clip without a track its range of the original's track", async () => {
        const bag = deps();
        await ensureAdminUser(bag.store, bag.env, bag.now());
        const user = await bag.store.findUserByEmail(ADMIN_EMAIL);
        if (!user) throw new Error("admin missing");
        const at = bag.now().toISOString();
        const asset = (id: string, kind: "original" | "export", parentAssetId: string | null) =>
            bag.store.insertAsset({
                id,
                userId: user.id,
                filename: "2026_0601_120000_F.MP4",
                contentType: "video/mp4",
                byteSize: 8,
                storageKey: `users/${user.id}/assets/${id}/clip.mp4`,
                kind,
                parentAssetId,
                createdAt: at,
            });
        await asset("00000000-0000-4000-8000-000000000001", "original", null);
        await asset("00000000-0000-4000-8000-000000000002", "export", "00000000-0000-4000-8000-000000000001");
        await bag.store.updateAsset(
            "00000000-0000-4000-8000-000000000001",
            { status: "ready", recordedAt: "2026-06-01T12:00:00.000Z", durationSec: 60 },
            at,
        );
        await bag.store.updateAsset(
            "00000000-0000-4000-8000-000000000002",
            { status: "ready", recordedAt: "2026-06-01T12:00:10.000Z", durationSec: 5 },
            at,
        );
        await bag.store.upsertGpsSummary({
            id: "00000000-0000-4000-8000-000000000003",
            userId: user.id,
            assetId: "00000000-0000-4000-8000-000000000001",
            pointCount: 60,
            startedAt: null,
            endedAt: null,
            distanceM: null,
            maxSpeedMps: null,
            createdAt: at,
            points: Array.from({ length: 60 }, (_, t) => ({ lat: 52, lon: 9 + t / 1000, t, speedMps: t })),
            telemetryVersion: 1,
        });
        await backfillGps(bag);
        const points = await bag.store.gpsPoints("00000000-0000-4000-8000-000000000002");
        expect(points.map((point) => point.t)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(points[0]?.speedMps).toBe(10);
    });

    async function frontAndRear(bag: Deps): Promise<{ userId: string; front: string; rear: string }> {
        const user = await bag.store.findUserByEmail(ADMIN_EMAIL);
        if (!user) throw new Error("admin missing");
        const at = bag.now().toISOString();
        const ids = { front: "00000000-0000-4000-8000-0000000000f1", rear: "00000000-0000-4000-8000-0000000000b1" };
        for (const [channel, id] of Object.entries(ids)) {
            const filename = `2026_0601_120000_${channel === "front" ? "F" : "R"}.MP4`;
            objects.set(`users/${user.id}/assets/${id}/${filename}`, new Uint8Array(8));
            await bag.store.insertAsset({
                id,
                userId: user.id,
                filename,
                contentType: "video/mp4",
                byteSize: 8,
                storageKey: `users/${user.id}/assets/${id}/${filename}`,
                kind: "original",
                createdAt: at,
            });
            await bag.store.updateAsset(id, { status: "ready", durationSec: 12, channel, description: "Stadt" }, at);
        }
        return { userId: user.id, ...ids };
    }

    async function listIds(app: ReturnType<typeof createApp>, cookie: string, query: string): Promise<string[]> {
        const response = await app.request(`/api/assets?${query}`, { headers: origin({ cookie }) });
        const body = (await response.json()) as { assets: { id: string }[] };
        return body.assets.map((asset) => asset.id);
    }

    it("approves every camera of a capture as one library entry", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(bag, app);
        const { front, rear } = await frontAndRear(bag);
        const rearBox = { startSec: 0, endSec: 2, x: 0.1, y: 0.1, w: 0.2, h: 0.2, style: "blur" };
        const approved = await app.request(`/api/assets/${front}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ startSec: 2, endSec: 8, blurByChannel: { rear: [rearBox] } }),
        });
        expect(approved.status).toBe(200);
        const primary = ((await approved.json()) as { asset: { id: string; channel: string } }).asset;
        expect(primary.channel).toBe("front");
        expect(await listIds(app, cookie, "surface=pending")).toEqual([]);
        expect(await listIds(app, cookie, "surface=library")).toEqual([primary.id]);
        const summary = await app.request("/api/me/summary", { headers: origin({ cookie }) });
        expect(((await summary.json()) as { videos: number }).videos).toBe(1);

        const renders: { channel: string | null; blur: unknown[]; endSec: number | null }[] = [];
        for (let job = await bag.store.claimJob("test", "2100-01-01T00:00:00.000Z"); job; ) {
            const clip = await bag.store.getAssetById(job.assetId);
            const payload = job.payload as { blur: unknown[]; endSec: number | null };
            renders.push({ channel: clip?.channel ?? null, blur: payload.blur, endSec: payload.endSec });
            await bag.store.finishJob(job.id, "2100-01-01T00:00:00.000Z");
            job = await bag.store.claimJob("test", "2100-01-01T00:00:00.000Z");
        }
        expect(renders.map((render) => render.channel).sort()).toEqual(["front", "rear"]);
        expect(renders.find((render) => render.channel === "rear")?.blur).toHaveLength(1);
        expect(renders.find((render) => render.channel === "front")?.blur).toHaveLength(0);
        expect(renders.every((render) => render.endSec === 8)).toBe(true);

        const clips = await bag.store.listAssets((await bag.store.findUserByEmail(ADMIN_EMAIL))!.id, {
            kind: "export",
        });
        for (const clip of clips) await bag.store.updateAsset(clip.id, { status: "ready" }, bag.now().toISOString());
        const channels = await app.request(`/api/assets/${primary.id}/channels`, { headers: origin({ cookie }) });
        const channelBody = (await channels.json()) as { assets: { channel: string; kind: string }[] };
        expect(channelBody.assets.map((asset) => [asset.channel, asset.kind])).toEqual([
            ["front", "export"],
            ["rear", "export"],
        ]);
        const removed = await app.request(`/api/assets/${primary.id}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(removed.status).toBe(200);
        expect(await bag.store.getAssetById(rear)).toBeNull();
        expect(await listIds(app, cookie, "kind=export")).toEqual([]);
    });

    it("joins a camera left pending to the capture's earlier approval", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(bag, app);
        const { userId: owner, front, rear } = await frontAndRear(bag);
        const at = bag.now().toISOString();
        const legacy = "00000000-0000-4000-8000-0000000000e1";
        await bag.store.insertAsset({
            id: legacy,
            userId: owner,
            filename: "2026_0601_120000_F.MP4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: `users/${owner}/assets/${legacy}/clip.mp4`,
            kind: "export",
            parentAssetId: front,
            createdAt: at,
        });
        await bag.store.updateAsset(legacy, { status: "ready", reviewStatus: "approved", channel: "front" }, at);
        await bag.store.updateAsset(front, { reviewStatus: "approved" }, at);
        expect(await listIds(app, cookie, "surface=pending")).toEqual([rear]);

        const approved = await app.request(`/api/assets/${rear}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({}),
        });
        expect(approved.status).toBe(200);
        const rearClip = ((await approved.json()) as { asset: { id: string; batchId: string } }).asset;
        expect((await bag.store.getAssetById(legacy))?.batchId).toBe(rearClip.batchId);
        expect(await listIds(app, cookie, "surface=pending")).toEqual([]);
        expect(await listIds(app, cookie, "surface=library")).toEqual([legacy]);
    });
});
