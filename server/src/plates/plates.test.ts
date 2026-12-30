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
import { closePlateOcr } from "./ocr.js";
import { readOriginal } from "./read.js";
import type { AutomaticPlateReading, PlateReader } from "./types.js";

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

async function readyVideo(bag: Deps, cookie: string, app: ReturnType<typeof createApp>): Promise<string> {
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
    });

    it("reads the invented plate from the synthetic original", async () => {
        const fixture = path.resolve("../tests/testdata/plate-read/berlin-plate.mp4");
        await readFile(fixture);
        const readings = await readOriginal({ path: fixture, durationSec: 2, width: 640, height: 360 });
        expect(readings.length).toBeGreaterThan(0);
        expect(readings[0]).toMatchObject({ country: "DE", city: "Berlin" });
        expect(readings[0]!.number.replace(/\s+/g, "")).toContain("BAB1234");
        expect(readings[0]!.endSec).toBeGreaterThanOrEqual(readings[0]!.startSec);
        expect(readings[0]!.boxW).toBeGreaterThan(20);
    }, 60_000);

    it("reads two plates from the same synthetic frame as separate readings", async () => {
        const fixture = path.resolve("../tests/testdata/plate-read/two-plates.mp4");
        await readFile(fixture);
        const readings = await readOriginal({ path: fixture, durationSec: 2, width: 1280, height: 360 });
        const numbers = readings.map((reading) => reading.number.replace(/\s+/g, ""));
        expect(readings.length).toBeGreaterThanOrEqual(2);
        expect(numbers.some((number) => number.includes("BAB1234"))).toBe(true);
        expect(numbers.some((number) => number.includes("MXY987"))).toBe(true);
        expect(new Set(readings.map((reading) => Math.round(reading.boxX))).size).toBeGreaterThanOrEqual(2);
    }, 90_000);
});
