import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import type { Deps } from "../deps.js";
import { DEV_COOKIE_SECRET, type Env } from "../env.js";
import { resetRateLimits } from "../http.js";
import { runDueJobs } from "../jobs.js";
import { createMemoryStore } from "../store/memory.js";
import type { ObjectStorage } from "../storage/s3.js";
import { createStoragePathConfig } from "../storage-path.js";
import { plateKey } from "./catalog.js";
import { closePlateDetector } from "./detect.js";
import { backfillPlates, enqueuePlates } from "./job.js";
import { closePlateOcr } from "./ocr.js";
import { automaticRow } from "./rows.js";
import { suppressedReadings, suppressionOf } from "./suppress.js";
import { readOriginal } from "./read.js";
import { type AutomaticPlateReading, PLATES_VERSION, type PlateReader } from "./types.js";

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "long-password";
const objects = new Map<string, Uint8Array>();

const SAMPLE: AutomaticPlateReading = {
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.91,
    startSec: 0.5,
    endSec: 1.5,
    boxX: 210,
    boxY: 225,
    boxW: 230,
    boxH: 60,
};

const SAMPLE_SECOND: AutomaticPlateReading = {
    number: "M XY 987",
    country: "DE",
    city: "München",
    confidence: 0.88,
    startSec: 0.5,
    endSec: 1.5,
    boxX: 850,
    boxY: 225,
    boxW: 230,
    boxH: 60,
};

const DETAILED: AutomaticPlateReading = {
    ...SAMPLE,
    number: "K AB 1234",
    city: "Stadt Köln",
    countryCode: "DE",
    rawPlate: "KAB1234",
    trackId: "t1",
    regionCode: "K",
    regionName: "Stadt Köln",
    parentRegion: "Nordrhein-Westfalen",
    isActiveCode: true,
    boxHistory: [
        { t: 0.5, x: 210, y: 225, w: 230, h: 60 },
        { t: 1.5, x: 260, y: 225, w: 230, h: 60 },
    ],
};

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
        async completeMultipart(key) {
            objects.set(key, new Uint8Array(8));
        },
        async abortMultipart() {},
        async head(key) {
            const body = objects.get(key);
            return body ? { size: body.byteLength } : null;
        },
        async sha256() {
            return "plate-hash";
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
        async localPath(key) {
            return `/tmp/${key}`;
        },
    };
}

function deps(plates: PlateReader): Deps {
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
        now: () => new Date("2026-06-01T12:00:00.000Z"),
        plates,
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

async function readyVideo(
    bag: Deps,
    cookie: string,
    app: ReturnType<typeof createApp>,
    isDistinct = false,
): Promise<string> {
    // Uploads share one hash, so a second video needs its own.
    if (isDistinct) bag.storage.sha256 = async (key) => `plate-hash-${key}`;
    const created = await app.request("/api/uploads", {
        method: "POST",
        headers: origin({ cookie }),
        body: JSON.stringify({ filename: "clip.mp4", contentType: "video/mp4", byteSize: 8 }),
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
    await bag.store.updateAsset(
        upload.assetId,
        { status: "ready", durationSec: 2, width: 640, height: 360 },
        "2026-06-01T12:00:00.000Z",
    );
    const ingest = await bag.store.claimJob("test", "2026-06-01T12:00:00.000Z");
    if (ingest) await bag.store.finishJob(ingest.id, "2026-06-01T12:00:00.000Z");
    return upload.assetId;
}

async function approve(bag: Deps, assetId: string): Promise<void> {
    await bag.store.updateAsset(assetId, { reviewStatus: "approved" }, "2026-06-01T12:00:00.000Z");
}

async function storedReading(reading: AutomaticPlateReading) {
    const bag = deps({ readOriginal: async () => [reading] });
    const app = createApp(bag);
    const cookie = await sessionCookie(app);
    const assetId = await readyVideo(bag, cookie, app);
    const owner = (await bag.store.findOperator())!.id;
    await bag.store.replaceAutomaticPlateReadings(owner, assetId, [reading], 1, "2026-06-01T12:00:00.000Z");
    const stored = async () => (await bag.store.listPlateReadings(owner, assetId))[0]!;
    const { id } = await stored();
    const patch = async (body: Record<string, unknown>) =>
        app.request(`/api/assets/${assetId}/plates/${id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify(body),
        });
    return { stored, patch };
}

describe("plate storage and owner API", () => {
    beforeEach(() => resetRateLimits());

    it("lists stored plates and the videos of one plate for the owner", async () => {
        const reader: PlateReader = { readOriginal: async () => [SAMPLE] };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        await bag.store.replaceAutomaticPlateReadings(
            (await bag.store.findOperator())!.id,
            assetId,
            [SAMPLE],
            1,
            "2026-06-01T12:00:00.000Z",
        );
        await approve(bag, assetId);
        const listed = await app.request("/api/plates", { headers: origin({ cookie }) });
        expect(listed.status).toBe(200);
        const body = (await listed.json()) as {
            plates: { key: string; number: string; country: string; city: string; assetCount: number }[];
        };
        expect(body.plates).toEqual([
            expect.objectContaining({ number: "B AB 1234", country: "DE", city: "Berlin", assetCount: 1 }),
        ]);
        const videos = await app.request(`/api/plates/${body.plates[0]!.key}/assets`, { headers: origin({ cookie }) });
        expect(videos.status).toBe(200);
        const videoBody = (await videos.json()) as { assets: { id: string; filename: string; status: string }[] };
        expect(videoBody.assets.map((asset) => asset.id)).toEqual([assetId]);
        expect(videoBody.assets[0]).toMatchObject({ filename: "clip.mp4", status: "ready" });
        const anonymous = await app.request("/api/plates");
        expect(anonymous.status).toBe(401);
        const publicGallery = await app.request("/api/public/gallery");
        expect(JSON.stringify(await publicGallery.json())).not.toContain("B AB 1234");
    });

    it("lists only plates of approved recordings and keeps the others stored", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        const first = await readyVideo(bag, cookie, app);
        const second = await readyVideo(bag, cookie, app, true);
        await bag.store.replaceAutomaticPlateReadings(owner, first, [SAMPLE], 1, at);
        await bag.store.replaceAutomaticPlateReadings(
            owner,
            second,
            [{ ...SAMPLE, city: "Potsdam", confidence: 0.99 }, SAMPLE_SECOND],
            1,
            at,
        );
        const stored = await bag.store.listPlateReadings(owner, second);
        const get = (url: string) => app.request(url, { headers: origin({ cookie }) });
        const listed = async () =>
            ((await (await get("/api/plates")).json()) as { plates: { number: string }[] }).plates;
        const videosOf = (reading: AutomaticPlateReading) =>
            get(`/api/plates/${plateKey(reading.country, reading.number)}/assets`);
        const videoIds = async (reading: AutomaticPlateReading) =>
            ((await (await videosOf(reading)).json()) as { assets: { id: string }[] }).assets.map((a) => a.id);

        expect(await listed(), "nothing approved").toEqual([]);
        expect((await videosOf(SAMPLE)).status).toBe(404);

        await approve(bag, first);
        expect(await listed(), "one approved").toEqual([
            expect.objectContaining({
                number: "B AB 1234",
                city: "Berlin",
                confidence: 0.91,
                assetCount: 1,
                readingCount: 1,
            }),
        ]);
        expect(await videoIds(SAMPLE)).toEqual([first]);
        expect((await videosOf(SAMPLE_SECOND)).status).toBe(404);

        const approved = await app.request(`/api/assets/${second}/approve`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ description: "Drive" }),
        });
        expect(approved.status).toBe(200);
        expect(await listed(), "both approved").toEqual([
            expect.objectContaining({ number: "B AB 1234", assetCount: 2, readingCount: 2 }),
            expect.objectContaining({ number: "M XY 987", assetCount: 1 }),
        ]);
        expect((await videoIds(SAMPLE)).sort()).toEqual([first, second].sort());

        const created = await app.request("/api/shares", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ assetId: second }),
        });
        const { token } = (await created.json()) as { token: string };
        await bag.store.updateAsset(second, { reviewStatus: "pending" }, at);
        expect(await listed(), "approval withdrawn").toEqual([
            expect.objectContaining({ number: "B AB 1234", assetCount: 1 }),
        ]);
        expect(await videoIds(SAMPLE)).toEqual([first]);
        expect(await bag.store.listPlateReadings(owner, second)).toEqual(stored);
        for (const url of [`/api/assets/${second}/plates`, `/api/public/shares/${token}/assets/${second}/plates`]) {
            expect(await (await get(url)).text(), url).toContain("M XY 987");
        }
    });

    it("judges approval per camera and includes approved clips", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        const add = async (
            n: number,
            filename: string,
            channel: string,
            extra: { kind?: "export"; batchId?: string; parentAssetId?: string } = {},
        ) => {
            const id = `00000000-0000-4000-8000-00000000000${n}`;
            await bag.store.insertAsset({
                id,
                userId: owner,
                filename,
                contentType: "video/mp4",
                byteSize: 8,
                storageKey: `users/${owner}/assets/${id}/${filename}`,
                kind: "original",
                createdAt: at,
                ...extra,
            });
            await bag.store.updateAsset(
                id,
                { status: "ready", durationSec: 45, channel, recordedAt: "2025-03-14T10:15:00.000Z" },
                at,
            );
            return id;
        };
        const front = await add(1, "2025_0314_101500_004201F.MP4", "front");
        const rear = await add(2, "2025_0314_101500_004202R.MP4", "rear");
        const batchId = "00000000-0000-4000-8000-000000000099";
        const clipFront = await add(3, "clip-f.mp4", "front", { kind: "export", batchId, parentAssetId: front });
        const clipRear = await add(4, "clip-r.mp4", "rear", { kind: "export", batchId, parentAssetId: front });
        await bag.store.replaceAutomaticPlateReadings(owner, front, [SAMPLE, SAMPLE_SECOND], 1, at);
        await bag.store.replaceAutomaticPlateReadings(owner, rear, [SAMPLE], 1, at);
        await bag.store.replaceAutomaticPlateReadings(owner, clipRear, [SAMPLE], 1, at);
        for (const id of [rear, clipFront, clipRear]) await approve(bag, id);

        const get = async (url: string) => (await app.request(url, { headers: origin({ cookie }) })).json();
        const { plates } = (await get("/api/plates")) as { plates: { key: string }[] };
        expect(plates).toEqual([expect.objectContaining({ number: "B AB 1234", assetCount: 2, readingCount: 2 })]);
        const { assets } = (await get(`/api/plates/${plates[0]!.key}/assets`)) as {
            assets: { id: string; readings: { assetId: string }[] }[];
        };
        expect(assets.map((asset) => [asset.id, asset.readings.map((row) => row.assetId)])).toEqual([
            [rear, [rear]],
            [clipRear, [clipRear]],
        ]);
    });

    it("lets a public or shared player read stored plates without listing them", async () => {
        const reader: PlateReader = { readOriginal: async () => [SAMPLE, SAMPLE_SECOND] };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(
            owner,
            assetId,
            [SAMPLE, SAMPLE_SECOND],
            1,
            "2026-06-01T12:00:00.000Z",
        );
        await bag.store.updateAsset(
            assetId,
            { visibility: "public", reviewStatus: "approved" },
            "2026-06-01T12:00:00.000Z",
        );
        const gallery = await app.request("/api/public/gallery", { headers: origin() });
        expect(JSON.stringify(await gallery.json())).not.toContain("B AB 1234");
        const publicPlates = await app.request(`/api/public/videos/${assetId}/plates`, { headers: origin() });
        expect(publicPlates.status).toBe(200);
        const publicBody = (await publicPlates.json()) as {
            width: number;
            readings: { number: string; box: { x: number } }[];
        };
        expect(publicBody.width).toBe(640);
        expect(publicBody.readings.map((reading) => reading.number).sort()).toEqual(["B AB 1234", "M XY 987"]);
        const created = await app.request("/api/shares", {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ assetId }),
        });
        expect(created.status).toBe(200);
        const share = (await created.json()) as { token: string };
        const shared = await app.request(`/api/public/shares/${share.token}/assets/${assetId}/plates`, {
            headers: origin(),
        });
        expect(shared.status).toBe(200);
        expect(JSON.stringify(await shared.json())).toContain("M XY 987");
        await bag.store.updateAsset(assetId, { visibility: "private" }, "2026-06-01T12:00:00.000Z");
        expect((await app.request(`/api/public/videos/${assetId}/plates`, { headers: origin() })).status).toBe(404);
    });

    it("stores two plates from the same frame as separate readings", async () => {
        const reader: PlateReader = { readOriginal: async () => [SAMPLE, SAMPLE_SECOND] };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(
            owner,
            assetId,
            [SAMPLE, SAMPLE_SECOND],
            1,
            "2026-06-01T12:00:00.000Z",
        );
        const readings = await app.request(`/api/assets/${assetId}/plates`, { headers: origin({ cookie }) });
        expect(readings.status).toBe(200);
        const readingBody = (await readings.json()) as { readings: { number: string; box: { x: number } }[] };
        expect(readingBody.readings).toHaveLength(2);
        expect(readingBody.readings.map((reading) => reading.number).sort()).toEqual(["B AB 1234", "M XY 987"]);
        await approve(bag, assetId);
        const listed = await app.request("/api/plates", { headers: origin({ cookie }) });
        const body = (await listed.json()) as { plates: { number: string; assetCount: number }[] };
        expect(body.plates.map((plate) => plate.number).sort()).toEqual(["B AB 1234", "M XY 987"]);
        expect(body.plates.every((plate) => plate.assetCount === 1)).toBe(true);
    });

    it("keeps a manual correction after a later re-read", async () => {
        let next: AutomaticPlateReading[] = [SAMPLE];
        const reader: PlateReader = {
            readOriginal: async () => next,
        };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [SAMPLE], 1, "2026-06-01T12:00:00.000Z");
        const stored = await bag.store.listPlateReadings(owner, assetId);
        const patched = await app.request(`/api/assets/${assetId}/plates/${stored[0]!.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ number: "B XY 9999", city: "Berlin", country: "DE" }),
        });
        expect(patched.status).toBe(200);
        next = [{ ...SAMPLE, number: "B AB 1234", confidence: 0.5 }];
        await bag.store.enqueueJob({
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            userId: owner,
            assetId,
            kind: "plates",
            status: "queued",
            attempts: 0,
            maxAttempts: 3,
            runAfter: "2026-06-01T12:00:00.000Z",
            lockedAt: null,
            lockedBy: null,
            lastError: null,
        });
        await runDueJobs(bag, 1);
        const after = await bag.store.listPlateReadings(owner, assetId);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
            number: "B XY 9999",
            confidence: 1,
            corrected: true,
            autoNumber: "B AB 1234",
            autoConfidence: 0.5,
        });
        await approve(bag, assetId);
        const listed = await app.request("/api/plates", { headers: origin({ cookie }) });
        const body = (await listed.json()) as { plates: { number: string }[] };
        expect(body.plates.map((plate) => plate.number)).toEqual(["B XY 9999"]);
        expect(plateKey("DE", "B XY 9999")).toBeTruthy();
    });

    it("keeps a correction on one of two simultaneous plates after a re-read", async () => {
        let next: AutomaticPlateReading[] = [SAMPLE, SAMPLE_SECOND];
        const reader: PlateReader = {
            readOriginal: async () => next,
        };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(
            owner,
            assetId,
            [SAMPLE, SAMPLE_SECOND],
            1,
            "2026-06-01T12:00:00.000Z",
        );
        const stored = await bag.store.listPlateReadings(owner, assetId);
        const berlin = stored.find((row) => row.number === "B AB 1234");
        expect(berlin).toBeTruthy();
        const patched = await app.request(`/api/assets/${assetId}/plates/${berlin!.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ number: "B XY 9999", city: "Berlin", country: "DE" }),
        });
        expect(patched.status).toBe(200);
        next = [
            { ...SAMPLE, confidence: 0.5 },
            { ...SAMPLE_SECOND, confidence: 0.4 },
        ];
        await bag.store.enqueueJob({
            id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
            userId: owner,
            assetId,
            kind: "plates",
            status: "queued",
            attempts: 0,
            maxAttempts: 3,
            runAfter: "2026-06-01T12:00:00.000Z",
            lockedAt: null,
            lockedBy: null,
            lastError: null,
        });
        await runDueJobs(bag, 1);
        const after = await bag.store.listPlateReadings(owner, assetId);
        expect(after).toHaveLength(2);
        expect(after.find((row) => row.corrected)).toMatchObject({
            number: "B XY 9999",
            confidence: 1,
            autoNumber: "B AB 1234",
            autoConfidence: 0.5,
        });
        expect(after.find((row) => !row.corrected)).toMatchObject({
            number: "M XY 987",
            confidence: 0.4,
            corrected: false,
        });
    });

    it("adds a missing reading by hand and keeps it after a re-read", async () => {
        let next: AutomaticPlateReading[] = [];
        const reader: PlateReader = { readOriginal: async () => next };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        const created = await app.request(`/api/assets/${assetId}/plates`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({
                number: "B XY 4242",
                country: "de",
                city: "Berlin",
                confidence: 0.3,
                startSec: 0.4,
                endSec: 1.6,
                box: { x: 210, y: 225, w: 230, h: 60 },
            }),
        });
        expect(created.status).toBe(200);
        const createdBody = (await created.json()) as {
            reading: { number: string; country: string; corrected: boolean };
        };
        expect(createdBody.reading).toMatchObject({
            number: "B XY 4242",
            country: "DE",
            confidence: 1,
            corrected: true,
            restorable: false,
        });
        const anonymous = await app.request(`/api/assets/${assetId}/plates`, {
            method: "POST",
            headers: origin(),
            body: JSON.stringify({ number: "B XY 4242" }),
        });
        expect(anonymous.status).toBe(401);
        next = [{ ...SAMPLE, number: "B XY 4242", city: "Berlin" }];
        await bag.store.enqueueJob({
            id: "abababab-abab-4aba-8aba-abababababab",
            userId: owner,
            assetId,
            kind: "plates",
            status: "queued",
            attempts: 0,
            maxAttempts: 3,
            runAfter: "2026-06-01T12:00:00.000Z",
            lockedAt: null,
            lockedBy: null,
            lastError: null,
        });
        await runDueJobs(bag, 1);
        const after = await bag.store.listPlateReadings(owner, assetId);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
            number: "B XY 4242",
            city: "Berlin",
            confidence: 1,
            corrected: true,
            autoConfidence: SAMPLE.confidence,
        });
    });

    it("corrects two plates in one video separately", async () => {
        const reader: PlateReader = { readOriginal: async () => [SAMPLE, SAMPLE_SECOND] };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(
            owner,
            assetId,
            [SAMPLE, SAMPLE_SECOND],
            1,
            "2026-06-01T12:00:00.000Z",
        );
        const stored = await bag.store.listPlateReadings(owner, assetId);
        const berlin = stored.find((row) => row.number === "B AB 1234");
        const munich = stored.find((row) => row.number === "M XY 987");
        expect(berlin && munich).toBeTruthy();
        const first = await app.request(`/api/assets/${assetId}/plates/${berlin!.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ number: "B XY 1111", city: "Berlin", country: "DE" }),
        });
        const second = await app.request(`/api/assets/${assetId}/plates/${munich!.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ number: "M ZZ 222", city: "München", country: "DE" }),
        });
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        const after = await bag.store.listPlateReadings(owner, assetId);
        expect(after.map((row) => row.number).sort()).toEqual(["B XY 1111", "M ZZ 222"]);
        expect(after.every((row) => row.corrected)).toBe(true);
    });

    it.each([
        { number: "B XY 9999" },
        { country: "AT" },
        { city: "Potsdam" },
        { city: null },
        { number: "B XY 9999", confidence: 0.2 },
        { city: "Potsdam", confidence: "high" },
    ])("stores a correction of %j as sure", async (body) => {
        const { stored, patch } = await storedReading({ ...SAMPLE, confidence: 0.42 });
        expect(await stored(), "before the correction").toMatchObject({ confidence: 0.42, corrected: false });
        const patched = await patch(body);
        expect(patched.status).toBe(200);
        expect(((await patched.json()) as { reading: unknown }).reading).toMatchObject({
            confidence: 1,
            corrected: true,
        });
        expect(await stored(), "after the correction").toMatchObject({
            ...body,
            confidence: 1,
            corrected: true,
            autoConfidence: 0.42,
        });
    });

    it("leaves the stored reading unchanged when a patch only sends confidence", async () => {
        const { stored, patch } = await storedReading({ ...SAMPLE, confidence: 0.42 });
        const before = await stored();
        expect((await patch({ confidence: 0.9 })).status).toBe(400);
        expect(await stored()).toEqual(before);
    });

    it("restores the automatic reading with its confidence", async () => {
        const automatic = { ...SAMPLE, confidence: 0.42 };
        const { stored, patch } = await storedReading(automatic);
        expect((await patch({ number: "W AB 12", country: "AT", city: "Wien" })).status).toBe(200);
        expect(await stored()).toMatchObject({ confidence: 1, corrected: true });
        const restored = await patch({ corrected: false, confidence: 1 });
        expect(restored.status).toBe(200);
        expect(await stored()).toMatchObject({ ...automatic, corrected: false });
    });

    it("exposes sightings and one entry per vehicle with its origin", async () => {
        const later: AutomaticPlateReading = {
            ...DETAILED,
            startSec: 8,
            endSec: 9,
            boxHistory: [{ t: 8, x: 300, y: 225, w: 230, h: 60 }],
        };
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [DETAILED, later], 2, "2026-06-01T12:00:00.000Z");

        const get = async (url: string, headers: Record<string, string> = {}) =>
            (await (await app.request(url, { headers: origin({ cookie, ...headers }) })).json()) as Record<
                string,
                Record<string, unknown>[]
            >;
        const body = await get(`/api/assets/${assetId}/plates`);
        expect(body.readings).toHaveLength(2);
        expect(body.readings![0]).toMatchObject({
            trackId: "t1",
            countryCode: "DE",
            rawPlate: "KAB1234",
            regionCode: "K",
            regionName: "Stadt Köln",
            parentRegion: "Nordrhein-Westfalen",
            isActiveCode: true,
            boxHistory: DETAILED.boxHistory,
        });
        expect(body.plates).toEqual([
            {
                trackId: "t1",
                countryCode: "DE",
                plate: "K AB 1234",
                rawPlate: "KAB1234",
                regionCode: "K",
                regionName: "Stadt Köln",
                parentRegion: "Nordrhein-Westfalen",
                isActiveCode: true,
                confidence: 0.91,
                boxHistory: [...DETAILED.boxHistory!, ...later.boxHistory!],
                sightings: [
                    expect.objectContaining({ readingId: body.readings![0]!.id, startSec: 0.5, endSec: 1.5 }),
                    expect.objectContaining({ readingId: body.readings![1]!.id, startSec: 8, endSec: 9 }),
                ],
            },
        ]);

        await approve(bag, assetId);
        const english = await get("/api/plates", { "accept-language": "en" });
        expect(english.plates![0]).toMatchObject({
            city: "City of Cologne",
            regionName: "City of Cologne",
            parentRegion: "North Rhine-Westphalia",
        });
        const queried = await get(`/api/assets/${assetId}/plates?lang=en`);
        expect(queried.plates![0]!.regionName).toBe("City of Cologne");

        await bag.store.updateAsset(
            assetId,
            { visibility: "public", reviewStatus: "approved" },
            "2026-06-01T12:00:00.000Z",
        );
        const shown = (await get(`/api/public/videos/${assetId}/plates`, { "accept-language": "en" })).readings![0]!;
        expect(shown).toMatchObject({ city: "City of Cologne", boxHistory: DETAILED.boxHistory });
        expect(shown).not.toHaveProperty("trackId");
        expect(shown).not.toHaveProperty("rawPlate");
    });

    it("moves the region with a corrected number and restores it", async () => {
        const { stored, patch } = await storedReading(DETAILED);
        const echoed = await patch({ number: "K AB 1234", country: "DE", city: "City of Cologne" });
        expect(echoed.status).toBe(200);
        expect(await stored(), "unchanged translated city").toMatchObject({ city: "Stadt Köln", regionCode: "K" });

        await patch({ number: "HH XY 12", country: "DE", city: "Stadt Köln" });
        expect(await stored(), "after the correction").toMatchObject({
            number: "HH XY 12",
            city: "Freie und Hansestadt Hamburg",
            regionCode: "HH",
            regionName: "Freie und Hansestadt Hamburg",
            parentRegion: "Hamburg",
            confidence: 1,
            rawPlate: "KAB1234",
            trackId: "t1",
        });

        await patch({ corrected: false });
        expect(await stored(), "after restoring").toMatchObject({ ...DETAILED, corrected: false });
    });

    it("corrects and restores every sighting of a vehicle together", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const front = await readyVideo(bag, cookie, app);
        const rear = await readyVideo(bag, cookie, app, true);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        const later = { ...DETAILED, startSec: 8, endSec: 9, boxHistory: [] };
        const other = { ...SAMPLE_SECOND, trackId: "t2" };
        await bag.store.replaceAutomaticPlateReadings(owner, front, [DETAILED, later, other], 1, at);
        await bag.store.replaceAutomaticPlateReadings(owner, rear, [DETAILED, other], 1, at);
        const list = (assetId: string) => bag.store.listPlateReadings(owner, assetId);
        const [first] = await list(front);
        const [rearFirst, rearOther] = await list(rear);
        const patch = (body: object) =>
            app.request(`/api/assets/${front}/plates/${first!.id}`, {
                method: "PATCH",
                headers: origin({ cookie }),
                body: JSON.stringify(body),
            });

        expect((await patch({ number: "HH XY 12", alsoReadingIds: [rearOther!.id] })).status).toBe(404);
        expect((await patch({ number: "HH XY 12", alsoReadingIds: "x" })).status).toBe(400);
        expect((await list(front)).some((row) => row.corrected)).toBe(false);

        const alsoReadingIds = [rearFirst!.id];
        expect((await patch({ number: "HH XY 12", alsoReadingIds })).status).toBe(200);
        const rows = [...(await list(front)), ...(await list(rear))];
        expect(rows.filter((row) => row.corrected)).toHaveLength(3);
        for (const row of rows.filter((item) => item.corrected)) {
            expect(row).toMatchObject({ number: "HH XY 12", regionCode: "HH", confidence: 1 });
        }
        expect(rows.filter((row) => row.number === "M XY 987")).toHaveLength(2);

        const added = { ...DETAILED, startSec: 30, endSec: 31, boxHistory: [] };
        await bag.store.replaceAutomaticPlateReadings(owner, front, [DETAILED, later, added], PLATES_VERSION, at);
        expect((await list(front)).map((row) => [row.number, row.corrected, row.autoNumber])).toEqual([
            ["HH XY 12", true, "K AB 1234"],
            ["HH XY 12", true, "K AB 1234"],
            ["HH XY 12", true, "K AB 1234"],
        ]);

        expect((await patch({ corrected: false, alsoReadingIds })).status).toBe(200);
        const restored = [...(await list(front)), (await list(rear))[0]!];
        expect(restored.every((row) => row.number === "K AB 1234" && !row.corrected)).toBe(true);
    });

    it("keeps a band region that only one recording of the vehicle read", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const front = await readyVideo(bag, cookie, app);
        const rear = await readyVideo(bag, cookie, app, true);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        const bare = {
            ...DETAILED,
            number: "AB-123-CD",
            country: "FR",
            countryCode: "FR",
            city: null,
            regionCode: null,
            regionName: null,
            parentRegion: null,
            isActiveCode: null,
        };
        const read = { ...bare, city: "Paris", regionCode: "75", regionName: "Paris", isActiveCode: true };
        await bag.store.replaceAutomaticPlateReadings(owner, front, [bare], 1, at);
        await bag.store.replaceAutomaticPlateReadings(owner, rear, [read], 1, at);
        const [first] = await bag.store.listPlateReadings(owner, front);
        const [second] = await bag.store.listPlateReadings(owner, rear);
        const response = await app.request(`/api/assets/${front}/plates/${first!.id}`, {
            method: "PATCH",
            headers: origin({ cookie }),
            body: JSON.stringify({ number: "AB-128-CD", country: "FR", city: "Paris", alsoReadingIds: [second!.id] }),
        });
        expect(response.status).toBe(200);
        for (const assetId of [front, rear]) {
            const [row] = await bag.store.listPlateReadings(owner, assetId);
            expect(row).toMatchObject({ number: "AB-128-CD", regionCode: "75", city: "Paris", corrected: true });
        }
    });

    it("keeps a corrected region through a re-read and refreshes the automatic one", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [DETAILED], 1, at);
        const [row] = await bag.store.listPlateReadings(owner, assetId);
        await bag.store.correctPlateReading(owner, row!.id, { number: "HH XY 12" }, at);

        const reread = { ...DETAILED, trackId: "t4", rawPlate: "KAB1284" };
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [reread], PLATES_VERSION, at);
        const after = await bag.store.listPlateReadings(owner, assetId);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
            number: "HH XY 12",
            regionCode: "HH",
            confidence: 1,
            trackId: "t4",
            rawPlate: "KAB1284",
            autoRegion: { regionCode: "K" },
        });

        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [], PLATES_VERSION, at);
        expect((await bag.store.listPlateReadings(owner, assetId))[0]).toMatchObject({
            number: "HH XY 12",
            regionCode: "HH",
            trackId: null,
        });
    });

    it("moves the span of a correction along with its new box history", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [DETAILED], 2, at);
        const [row] = await bag.store.listPlateReadings(owner, assetId);
        await bag.store.correctPlateReading(owner, row!.id, { number: "HH XY 12" }, at);
        const boxHistory = [
            { t: 0.2, x: 200, y: 225, w: 230, h: 60 },
            { t: 1.8, x: 270, y: 225, w: 230, h: 60 },
        ];
        const reread = { ...DETAILED, startSec: 0.2, endSec: 1.8, boxX: 270, boxHistory };
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [reread], PLATES_VERSION, at);
        expect(await bag.store.listPlateReadings(owner, assetId)).toMatchObject([
            { number: "HH XY 12", corrected: true, startSec: 0.2, endSec: 1.8, boxX: 270, boxHistory },
        ]);
    });

    it("adds the region to a correction stored by an older reader", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        const at = "2026-06-01T12:00:00.000Z";
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [SAMPLE], 1, at);
        const [row] = await bag.store.listPlateReadings(owner, assetId);
        await bag.store.correctPlateReading(owner, row!.id, { city: "Berlin" }, at);
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [], PLATES_VERSION, at);
        expect((await bag.store.listPlateReadings(owner, assetId))[0]).toMatchObject({
            number: "B AB 1234",
            city: "Berlin",
            regionCode: "B",
            parentRegion: "Berlin",
            corrected: true,
        });
    });

    it("derives the region of a plate added by hand", async () => {
        const bag = deps({ readOriginal: async () => [] });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const created = await app.request(`/api/assets/${assetId}/plates`, {
            method: "POST",
            headers: origin({ cookie }),
            body: JSON.stringify({ number: "NI SH 2004", country: "de" }),
        });
        expect(((await created.json()) as { reading: unknown }).reading).toMatchObject({
            countryCode: "DE",
            city: "Landkreis Nienburg/Weser",
            regionCode: "NI",
            parentRegion: "Niedersachsen",
            isActiveCode: true,
            confidence: 1,
            restorable: false,
        });
    });

    it("queues videos read by the previous reader again", async () => {
        let reads = 0;
        const bag = deps({
            readOriginal: async () => {
                reads += 1;
                return [DETAILED];
            },
        });
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.replaceAutomaticPlateReadings(owner, assetId, [SAMPLE], 1, "2026-06-01T12:00:00.000Z");
        await backfillPlates(bag);
        await runDueJobs(bag, 1);
        expect(reads).toBe(1);
        expect((await bag.store.listPlateReadings(owner, assetId))[0]!.number).toBe("K AB 1234");
    });

    describe("deleting a plate", () => {
        const at = "2026-06-01T12:00:00.000Z";
        const SIGN: AutomaticPlateReading = {
            ...DETAILED,
            number: "TEMPTIN",
            rawPlate: "TEMPTIN",
            country: null,
            countryCode: null,
            city: null,
            regionCode: null,
            regionName: null,
            parentRegion: null,
            isActiveCode: null,
            confidence: 0.5,
        };

        async function setup(readings: AutomaticPlateReading[]) {
            const reader = { next: readings, reads: 0 };
            const bag = deps({
                readOriginal: async () => {
                    reader.reads += 1;
                    return reader.next;
                },
            });
            const app = createApp(bag);
            const cookie = await sessionCookie(app);
            const assetId = await readyVideo(bag, cookie, app);
            const owner = (await bag.store.findOperator())!.id;
            await bag.store.replaceAutomaticPlateReadings(owner, assetId, readings, PLATES_VERSION - 1, at);
            const list = (id = assetId) => bag.store.listPlateReadings(owner, id);
            const remove = (readingId: string, query = "", id = assetId) =>
                app.request(`/api/assets/${id}/plates/${readingId}${query}`, {
                    method: "DELETE",
                    headers: origin({ cookie }),
                });
            return { bag, app, cookie, assetId, owner, reader, list, remove };
        }

        it("removes the plate everywhere and keeps it out of later re-reads", async () => {
            const { bag, app, cookie, assetId, owner, reader, list, remove } = await setup([SIGN, SAMPLE_SECOND]);
            await bag.store.updateAsset(assetId, { visibility: "public", reviewStatus: "approved" }, at);
            const [sign] = await list();
            const removed = await remove(sign!.id);
            expect(removed.status).toBe(200);
            expect(await removed.json()).toEqual({ deleted: [sign!.id] });

            const expectGone = async () => {
                expect((await list()).map((row) => row.number)).toEqual(["M XY 987"]);
                for (const url of [
                    "/api/plates",
                    `/api/assets/${assetId}/plates`,
                    `/api/public/videos/${assetId}/plates`,
                ]) {
                    const body = JSON.stringify(await (await app.request(url, { headers: origin({ cookie }) })).json());
                    expect(body, url).toContain("M XY 987");
                    expect(body, url).not.toContain("TEMPTIN");
                    expect(body, url).not.toContain("QX 4711");
                }
            };
            await expectGone();
            expect((await remove(sign!.id)).status).toBe(404);

            // The stored scan is older than the reader, as after a version bump.
            reader.next = [{ ...SIGN, number: "QX 4711", rawPlate: "QX4711", trackId: "t7" }, SAMPLE_SECOND];
            await backfillPlates(bag);
            await runDueJobs(bag, 1);
            expect(reader.reads).toBe(1);
            await expectGone();

            reader.next = [SIGN, SAMPLE_SECOND];
            await enqueuePlates(bag, (await bag.store.getAsset(owner, assetId))!);
            await runDueJobs(bag, 1);
            expect(reader.reads).toBe(2);
            await expectGone();

            await bag.store.replaceAutomaticPlateReadings(owner, assetId, [SIGN], PLATES_VERSION + 1, at);
            expect(await list()).toEqual([]);
        });

        it("holds when the owner deletes while a re-read is running", async () => {
            const { bag, assetId, owner, list, remove } = await setup([SIGN]);
            const [sign] = await list();
            bag.plates = {
                readOriginal: async () => {
                    expect((await remove(sign!.id)).status).toBe(200);
                    return [SIGN];
                },
            };
            await backfillPlates(bag);
            await runDueJobs(bag, 1);
            expect(await bag.store.listVideosNeedingPlates(PLATES_VERSION)).toEqual([]);
            expect(await list(assetId)).toEqual([]);
        });

        it("removes every sighting of the vehicle, also a corrected one", async () => {
            const later = { ...DETAILED, startSec: 8, endSec: 9, boxHistory: [] };
            const { bag, app, cookie, assetId, owner, list, remove } = await setup([DETAILED, later, SAMPLE_SECOND]);
            const rear = await readyVideo(bag, cookie, app, true);
            await bag.store.replaceAutomaticPlateReadings(owner, rear, [DETAILED, SAMPLE_SECOND], 1, at);
            const [first, second] = await list();
            const [rearFirst, rearOther] = await list(rear);
            await bag.store.correctPlateReading(owner, first!.id, { number: "HH XY 12" }, at);
            await bag.store.correctPlateReading(owner, rearFirst!.id, { number: "HH XY 12" }, at);

            expect((await remove(first!.id, `?alsoReadingIds=${rearOther!.id}`)).status).toBe(404);
            expect((await remove(rearFirst!.id)).status, "reading of another recording").toBe(404);
            expect(await list()).toHaveLength(3);

            const removed = await remove(first!.id, `?alsoReadingIds=${rearFirst!.id}`);
            expect(await removed.json()).toEqual({ deleted: [first!.id, second!.id, rearFirst!.id] });
            for (const id of [assetId, rear]) {
                expect((await list(id)).map((row) => row.number)).toEqual(["M XY 987"]);
                await bag.store.replaceAutomaticPlateReadings(owner, id, [DETAILED, SAMPLE_SECOND], PLATES_VERSION, at);
                expect((await list(id)).map((row) => row.number)).toEqual(["M XY 987"]);
            }
        });

        it("refuses visitors and other accounts", async () => {
            const { bag, app, assetId, list, remove } = await setup([SIGN]);
            await bag.store.updateAsset(assetId, { visibility: "public", reviewStatus: "approved" }, at);
            const [sign] = await list();
            const anonymous = await app.request(`/api/assets/${assetId}/plates/${sign!.id}`, {
                method: "DELETE",
                headers: origin(),
            });
            expect(anonymous.status).toBe(401);
            const open = await app.request(`/api/public/videos/${assetId}/plates/${sign!.id}`, {
                method: "DELETE",
                headers: origin(),
            });
            expect(open.status).toBeGreaterThanOrEqual(400);
            const stranger = "99999999-9999-4999-8999-999999999999";
            expect(await bag.store.deletePlateReading(stranger, assetId, sign!.id, at)).toEqual([]);
            expect((await remove("unknown")).status).toBe(404);
            expect(await list()).toHaveLength(1);
        });
    });

    it("stores a plate read failure without the plate text", async () => {
        const reader: PlateReader = {
            readOriginal: async () => {
                throw new Error("B AB 1234");
            },
        };
        const bag = deps(reader);
        const app = createApp(bag);
        const cookie = await sessionCookie(app);
        const assetId = await readyVideo(bag, cookie, app);
        const owner = (await bag.store.findOperator())!.id;
        await bag.store.enqueueJob({
            id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            userId: owner,
            assetId,
            kind: "plates",
            status: "queued",
            attempts: 0,
            maxAttempts: 1,
            runAfter: "2026-06-01T12:00:00.000Z",
            lockedAt: null,
            lockedBy: null,
            lastError: null,
        });
        await runDueJobs(bag, 1);
        const asset = await bag.store.getAsset(owner, assetId);
        expect(asset?.status).toBe("ready");
        expect(asset?.error).toBeNull();
        const listed = await app.request(`/api/assets/${assetId}/plates`, { headers: origin({ cookie }) });
        expect(JSON.stringify(await listed.json())).not.toContain("B AB 1234");
    });
});

describe("local plate reader", () => {
    afterAll(async () => {
        await closePlateOcr();
        await closePlateDetector();
    });

    it("reads the invented plate from the synthetic original", async () => {
        const fixture = path.resolve("../tests/testdata/plate-read/berlin-plate.mp4");
        await readFile(fixture);
        const readings = await readOriginal({ path: fixture, durationSec: 2, width: 640, height: 360 });
        expect(readings.length).toBeGreaterThan(0);
        expect(readings).toHaveLength(1);
        expect(readings[0]).toMatchObject({
            number: "B AB 1234",
            country: "DE",
            city: "Berlin",
            countryCode: "DE",
            rawPlate: "BAB1234",
            regionCode: "B",
            regionName: "Berlin",
            parentRegion: "Berlin",
            isActiveCode: true,
            trackId: "t1",
        });
        expect(readings[0]!.boxHistory!.length).toBeGreaterThan(1);
        expect(readings[0]!.number.replace(/\s+/g, "")).toContain("BAB1234");
        expect(readings[0]!.endSec).toBeGreaterThanOrEqual(readings[0]!.startSec);
        expect(readings[0]!.boxW).toBeGreaterThan(20);
    }, 60_000);

    it("reads two plates from the same synthetic frame as separate readings", async () => {
        const fixture = path.resolve("../tests/testdata/plate-read/two-plates.mp4");
        await readFile(fixture);
        const readings = await readOriginal({ path: fixture, durationSec: 2, width: 1280, height: 360 });
        const numbers = readings.map((reading) => reading.number.replace(/\s+/g, ""));
        expect(readings).toHaveLength(2);
        expect(new Set(readings.map((reading) => reading.trackId)).size).toBe(2);
        expect(numbers.some((number) => number.includes("BAB1234"))).toBe(true);
        expect(numbers.some((number) => number.includes("MXY987"))).toBe(true);
        expect(new Set(readings.map((reading) => Math.round(reading.boxX))).size).toBeGreaterThanOrEqual(2);
        const [first, second] = readings as [AutomaticPlateReading, AutomaticPlateReading];
        const at = "2026-06-01T12:00:00.000Z";
        const deleted = suppressionOf(automaticRow("u", "a", first, at), at);
        const misread = { ...first, number: "QX 4711", rawPlate: "QX4711" };
        expect([...suppressedReadings([misread, second], [deleted])]).toEqual([misread]);
    }, 90_000);
});
