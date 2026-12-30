import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { resetRateLimits } from "./http.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { backfillGps, runDueJobs } from "./jobs.js";
import { trackDistanceM } from "./gps-text.js";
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

async function sessionCookie(app: ReturnType<typeof createApp>): Promise<string> {
    const setup = await app.request("/api/setup", {
        method: "POST",
        headers: origin(),
        body: JSON.stringify({ email: ADMIN_EMAIL, username: "operator", password: ADMIN_PASSWORD }),
    });
    expect(setup.status).toBe(200);
    return (setup.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("cloud API", () => {
    it("blocks uploads until a storage path is configured", async () => {
        const bag = deps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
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
        const cookie = await sessionCookie(app);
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
            username: null,
            isOperator: false,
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
        const cookie = await sessionCookie(app);
        const response = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "big.mp4", contentType: "video/mp4", byteSize: 5000 }),
        });
        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({ error: "file_too_large" });
    });

    it("accepts an upload no matter how much the account already stores", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const user = await bag.store.findUserByEmail(ADMIN_EMAIL);
        const storedBytes = 5 * 1024 ** 4;
        await bag.store.insertAsset({
            id: "22222222-2222-4222-8222-222222222222",
            userId: user!.id,
            filename: "archive.mp4",
            contentType: "video/mp4",
            byteSize: storedBytes,
            storageKey: "archive",
            kind: "original",
            folderId: null,
            batchId: null,
            createdAt: bag.now().toISOString(),
        });
        const me = await app.request("/api/me", { headers: origin({ cookie }) });
        const profile = (await me.json()) as Record<string, unknown>;
        expect(profile.storageUsedBytes).toBe(storedBytes);
        expect(profile).not.toHaveProperty("storageQuotaBytes");
        const response = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "next.mp4", contentType: "video/mp4", byteSize: 8 }),
        });
        expect(response.status).toBe(200);
    });

    it("lists a pending recording only after processing finishes", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const created = await app.request("/api/uploads", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ filename: "clip.mp4", contentType: "video/mp4", byteSize: 8 }),
        });
        expect(created.status).toBe(200);
        const upload = (await created.json()) as { uploadId: string; assetId: string };
        expect(await listIds(app, cookie, "surface=pending")).toEqual([]);
        await app.request(`/api/uploads/${upload.uploadId}/parts`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ partNumber: 1, etag: "etag-1", size: 8 }),
        });
        await app.request(`/api/uploads/${upload.uploadId}/complete`, {
            method: "POST",
            headers: origin({ cookie }),
        });
        const processing = await app.request(`/api/assets/${upload.assetId}`, { headers: origin({ cookie }) });
        expect(((await processing.json()) as { asset: { status: string } }).asset.status).toBe("processing");
        expect(await listIds(app, cookie, "surface=pending")).toEqual([]);
        await bag.store.updateAsset(upload.assetId, { status: "ready", durationSec: 12 }, bag.now().toISOString());
        expect(await listIds(app, cookie, "surface=pending")).toEqual([upload.assetId]);
    });

    it("approves a stream copy and then deletes the stored objects", async () => {
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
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
        const approvedBody = (await approved.json()) as { asset: { id: string; kind: string } };
        expect(approvedBody.asset).toMatchObject({ id: upload.assetId, kind: "original" });
        const library = await app.request("/api/assets?surface=library", { headers: origin({ cookie }) });
        const libraryBody = (await library.json()) as {
            assets: { id: string; filename: string; kind: string; description: string; hasGps: boolean }[];
        };
        expect(libraryBody.assets.map((asset) => asset.kind)).toEqual(["original"]);
        expect(libraryBody.assets[0]?.description).toBe("Stadt");
        expect(await bag.store.claimJob("test", "2100-01-01T00:00:00.000Z")).toMatchObject({ kind: "ingest" });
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
        await sessionCookie(app);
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
            body: JSON.stringify({ login: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
        });
        expect(response.status).toBe(403);
    });

    it("gives a clip without a track its range of the original's track", async () => {
        const bag = deps();
        await sessionCookie(createApp(bag));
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
        const cookie = await sessionCookie(app);
        const { userId, front, rear } = await frontAndRear(bag);
        const pendingSummary = await app.request("/api/me/summary", { headers: origin({ cookie }) });
        expect(await pendingSummary.json()).toMatchObject({
            videos: 0,
            uploaded: 1,
            pending: 1,
            processing: 0,
            failed: 0,
            bytes: 16,
            averageDurationSec: null,
            distanceM: null,
        });
        const approved = await app.request(`/api/assets/${front}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ startSec: 2, endSec: 8 }),
        });
        expect(approved.status).toBe(200);
        const primary = ((await approved.json()) as { asset: { id: string; channel: string } }).asset;
        expect(primary).toMatchObject({ id: front, channel: "front" });
        expect(await listIds(app, cookie, "surface=pending")).toEqual([]);
        expect(await listIds(app, cookie, "surface=library")).toEqual([front]);
        const at = bag.now().toISOString();
        const points = Array.from({ length: 13 }, (_, t) => ({ lat: 52, lon: 9 + t * 0.001, t }));
        await bag.store.upsertGpsSummary({
            id: "00000000-0000-4000-8000-0000000000g1",
            userId,
            assetId: front,
            pointCount: points.length,
            startedAt: at,
            endedAt: null,
            distanceM: trackDistanceM(points),
            maxSpeedMps: null,
            createdAt: at,
            points,
            telemetryVersion: 1,
        });
        await bag.store.upsertGpsSummary({
            id: "00000000-0000-4000-8000-0000000000g2",
            userId,
            assetId: rear,
            pointCount: points.length,
            startedAt: at,
            endedAt: null,
            distanceM: trackDistanceM(points) * 2,
            maxSpeedMps: null,
            createdAt: at,
            points: points.map((point) => ({ ...point, lon: point.lon + 1 })),
            telemetryVersion: 1,
        });
        await bag.store.insertCollection({
            id: "00000000-0000-4000-8000-0000000000c1",
            userId,
            name: "Tour",
            visibility: "private",
            createdAt: at,
        });
        const summary = await app.request("/api/me/summary", { headers: origin({ cookie }) });
        const body = (await summary.json()) as {
            videos: number;
            uploaded: number;
            pending: number;
            durationSec: number;
            averageDurationSec: number;
            distanceM: number;
            withGps: number;
            playlists: number;
            bytes: number;
            recent: { id: string }[];
            routePlaces: { cities: { name: string }[]; countries: { code: string }[] };
            platePlaces: { cities: unknown[]; countries: unknown[] };
        };
        expect(body.videos).toBe(1);
        expect(body.routePlaces.countries.map((row) => row.code)).toEqual(["DE"]);
        expect(body.platePlaces).toEqual({ cities: [], countries: [] });
        expect(body.uploaded).toBe(1);
        expect(body.pending).toBe(0);
        expect(body.durationSec).toBe(6);
        expect(body.averageDurationSec).toBe(6);
        expect(body.withGps).toBe(1);
        expect(body.playlists).toBe(1);
        expect(body.bytes).toBe(16);
        expect(body.recent.map((asset) => asset.id)).toEqual([front]);
        expect(body.distanceM).toBeCloseTo(trackDistanceM(points.filter((point) => point.t >= 2 && point.t <= 8)));
        expect(await bag.store.claimJob("test", "2100-01-01T00:00:00.000Z")).toBeNull();
        const stored = await bag.store.getAssetById(rear);
        expect(stored?.reviewStatus).toBe("approved");
        expect(stored?.overlay).toMatchObject({ trimStartSec: 2, trimEndSec: 8 });
        const channels = await app.request(`/api/assets/${front}/channels`, { headers: origin({ cookie }) });
        const channelBody = (await channels.json()) as { assets: { channel: string; kind: string }[] };
        expect(channelBody.assets.map((asset) => [asset.channel, asset.kind])).toEqual([
            ["front", "original"],
            ["rear", "original"],
        ]);
        const cleared = await app.request(`/api/assets/${front}/trim`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ clear: true }),
        });
        expect(cleared.status).toBe(200);
        expect((await bag.store.getAssetById(rear))?.overlay).toMatchObject({ trimEndSec: null });
        const removed = await app.request(`/api/assets/${front}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(removed.status).toBe(200);
        expect(await bag.store.getAssetById(rear)).toBeNull();
    });

    it("treats already stored VIOFO pairs with different counters as one capture everywhere", async () => {
        resetRateLimits();
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const user = await bag.store.findUserByEmail(ADMIN_EMAIL);
        if (!user) throw new Error("admin missing");
        const at = bag.now().toISOString();
        const stored = async (n: number, filename: string, channel: string, recordedAt: string) => {
            const id = `00000000-0000-4000-8000-00000000010${n}`;
            await bag.store.insertAsset({
                id,
                userId: user.id,
                filename,
                contentType: "video/mp4",
                byteSize: 8,
                storageKey: `users/${user.id}/assets/${id}/${filename}`,
                kind: "original",
                batchId: "00000000-0000-4000-8000-000000000199",
                createdAt: at,
            });
            await bag.store.updateAsset(id, { status: "ready", durationSec: 45, channel, recordedAt }, at);
            return id;
        };
        const call = async (method: string, path: string, body?: unknown) => {
            const response = await app.request(path, {
                method,
                headers: origin({ cookie }),
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            expect(response.status, path).toBe(200);
            return (await response.json()) as {
                assets: { id: string; channel: string }[];
                tracks: { assetId: string }[];
                plates: { key: string; assetCount: number }[];
            };
        };
        const drive = "2025-03-14T10:15:00.000Z";
        const park = "2025-03-14T11:00:00.000Z";
        const interior = await stored(1, "2025_0314_101500_004202I.MP4", "interior", drive);
        const front = await stored(2, "2025_0314_101500_004201F.MP4", "front", drive);
        const parkedFront = await stored(3, "2025_0314_110000_004211PF.MP4", "front", park);
        const parkedRear = await stored(4, "2025_0314_110000_004212PR.MP4", "rear", park);

        expect((await listIds(app, cookie, "surface=pending")).sort()).toEqual([front, parkedFront]);
        const channels = await call("GET", `/api/assets/${interior}/channels`);
        expect(channels.assets.map((asset) => [asset.id, asset.channel])).toEqual([
            [front, "front"],
            [interior, "interior"],
        ]);

        const points = Array.from({ length: 10 }, (_, t) => ({ lat: 52, lon: 9 + t * 0.001, t }));
        for (const id of [front, interior]) {
            await call("POST", `/api/assets/${id}/plates`, { number: "B XY 4242", country: "de" });
            await bag.store.upsertGpsSummary({
                id: `${id}-gps`,
                userId: user.id,
                assetId: id,
                pointCount: points.length,
                startedAt: at,
                endedAt: null,
                distanceM: trackDistanceM(points),
                maxSpeedMps: null,
                createdAt: at,
                points,
            });
        }
        const { plates } = await call("GET", "/api/plates");
        expect(plates.map((plate) => plate.assetCount)).toEqual([1]);
        const seen = await call("GET", `/api/plates/${encodeURIComponent(plates[0]!.key)}/assets`);
        expect(seen.assets.map((asset) => asset.id)).toEqual([front]);

        await call("POST", `/api/assets/${front}/approve`, { description: "Stadt" });
        expect((await bag.store.getAssetById(interior))?.reviewStatus).toBe("approved");
        expect(await listIds(app, cookie, "surface=library")).toEqual([front]);
        expect((await call("GET", "/api/tracks")).tracks.map((track) => track.assetId)).toEqual([front]);

        await call("DELETE", `/api/assets/${parkedFront}`);
        expect(await bag.store.getAssetById(parkedRear)).toBeNull();
        await call("DELETE", `/api/assets/${front}`);
        expect(await bag.store.getAssetById(interior)).toBeNull();
    });

    it.each([
        ["pending", "approved"],
        ["approved", "pending"],
    ] as const)("deleting a %s camera keeps the %s camera of its capture", async (removed, kept) => {
        resetRateLimits();
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const { userId, front, rear } = await frontAndRear(bag);
        const at = bag.now().toISOString();
        const sibling = "00000000-0000-4000-8000-0000000000c2";
        await bag.store.insertAsset({
            id: sibling,
            userId,
            filename: "2026_0601_120000_I.MP4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: `users/${userId}/assets/${sibling}/2026_0601_120000_I.MP4`,
            kind: "original",
            createdAt: at,
        });
        await bag.store.updateAsset(front, { reviewStatus: kept }, at);
        await bag.store.updateAsset(rear, { reviewStatus: removed }, at);
        await bag.store.updateAsset(sibling, { status: "ready", durationSec: 12, reviewStatus: removed }, at);

        const channels = await app.request(`/api/assets/${rear}/channels`, { headers: origin({ cookie }) });
        const body = (await channels.json()) as { assets: { id: string }[] };
        expect(body.assets.map((asset) => asset.id)).toEqual([rear, sibling]);

        const response = await app.request(`/api/assets/${rear}`, {
            method: "DELETE",
            headers: origin({ cookie }),
        });
        expect(response.status).toBe(200);
        expect(await bag.store.getAssetById(rear)).toBeNull();
        expect(await bag.store.getAssetById(sibling)).toBeNull();
        expect((await bag.store.getAssetById(front))?.reviewStatus).toBe(kept);
    });

    it("joins a camera left pending to the capture's earlier approval", async () => {
        resetRateLimits();
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const { front, rear } = await frontAndRear(bag);
        await bag.store.updateAsset(front, { reviewStatus: "approved" }, bag.now().toISOString());
        expect(await listIds(app, cookie, "surface=pending")).toEqual([rear]);

        const approved = await app.request(`/api/assets/${rear}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({}),
        });
        expect(approved.status).toBe(200);
        expect((await bag.store.getAssetById(front))?.reviewStatus).toBe("approved");
        expect((await bag.store.getAssetById(rear))?.reviewStatus).toBe("approved");
        expect(await listIds(app, cookie, "surface=pending")).toEqual([]);
        expect(await listIds(app, cookie, "surface=library")).toEqual([front]);
    });

    it("replaces a recording poster in place for the owner only", async () => {
        resetRateLimits();
        const bag = await readyDeps();
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const { front, rear } = await frontAndRear(bag);
        const first = jpegBytes(0x11);
        const second = jpegBytes(0x22);
        const rearJpeg = jpegBytes(0x33);
        const posterKey = `users/${(await bag.store.findUserByEmail(ADMIN_EMAIL))!.id}/assets/${front}/2026_0601_120000_F.MP4.poster.jpg`;
        objects.set(posterKey, first);
        await bag.store.updateAsset(
            front,
            { posterStorageKey: posterKey, reviewStatus: "approved" },
            bag.now().toISOString(),
        );
        await bag.store.updateAsset(rear, { reviewStatus: "approved" }, bag.now().toISOString());

        const anonymous = await app.request(`/api/assets/${front}/poster`, {
            method: "PUT",
            headers: { origin: "http://localhost:5173", "content-type": "image/jpeg" },
            body: second,
        });
        expect(anonymous.status).toBe(401);

        const foreignId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        await bag.store.insertUser({
            id: "11111111-1111-4111-8111-111111111111",
            email: "other@example.com",
            username: null,
            isOperator: false,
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
        await bag.store.updateAsset(foreignId, { status: "ready" }, bag.now().toISOString());
        const foreign = await app.request(`/api/assets/${foreignId}/poster`, {
            method: "PUT",
            headers: origin({ cookie, "content-type": "image/jpeg" }),
            body: second,
        });
        expect(foreign.status).toBe(404);

        const replaced = await app.request(`/api/assets/${front}/poster`, {
            method: "PUT",
            headers: origin({ cookie, "content-type": "image/jpeg" }),
            body: second,
        });
        expect(replaced.status).toBe(200);
        expect(((await replaced.json()) as { asset: { hasPoster: boolean } }).asset.hasPoster).toBe(true);
        expect(objects.get(posterKey)).toEqual(second);
        expect([...objects.keys()].filter((key) => key.endsWith(".poster.jpg"))).toEqual([posterKey]);

        const served = await app.request(`/api/assets/${front}/poster`, { headers: origin({ cookie }) });
        expect(served.status).toBe(200);
        expect(served.headers.get("cache-control")).toBe("private, no-cache");
        expect(new Uint8Array(await served.arrayBuffer())).toEqual(second);

        const rearSaved = await app.request(`/api/assets/${rear}/poster`, {
            method: "PUT",
            headers: origin({ cookie, "content-type": "image/jpeg" }),
            body: rearJpeg,
        });
        expect(rearSaved.status).toBe(200);
        const rearKey = `users/${(await bag.store.findUserByEmail(ADMIN_EMAIL))!.id}/assets/${rear}/2026_0601_120000_R.MP4.poster.jpg`;
        expect(objects.get(rearKey)).toEqual(rearJpeg);
        expect(objects.get(posterKey)).toEqual(second);

        const library = await app.request("/api/assets?surface=library", { headers: origin({ cookie }) });
        const listed = ((await library.json()) as { assets: { id: string }[] }).assets;
        expect(listed.map((asset) => asset.id)).toEqual([front]);
    });
});

function jpegBytes(tag: number): Uint8Array<ArrayBuffer> {
    return Uint8Array.from([0xff, 0xd8, 0xff, tag, 0xd9]);
}
