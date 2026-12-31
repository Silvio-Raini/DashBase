import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { type VehicleScan, type VehicleScanner, vehicleView } from "./following-distance/detect.js";
import { backfillDistance, DISTANCE_VERSION, distanceFacing, enqueueDistance } from "./following-distance/job.js";
import { resetRateLimits } from "./http.js";
import { backfillPlates, runDueJobs } from "./jobs.js";
import type { AutomaticPlateReading, PlateReader } from "./plates/types.js";
import { type ProcessingView, queuedJob, settleProcessing, UPLOAD_BATCH_LEASE_MS } from "./processing-state.js";
import { createFsStorage } from "./storage/fs.js";
import { createStoragePathConfig } from "./storage-path.js";
import { createMemoryStore } from "./store/memory.js";
import type { VideoAnalyzer } from "./video-analysis/analyzer.js";
import { ANALYSIS_VERSION, backfillAnalysis } from "./video-analysis/job.js";
import { emptyFrame, type VideoAnalysis } from "./video-analysis/types.js";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/testdata");
const CLIP = path.join(FIXTURES, "no-gps-h264/clip-no-gps.mp4");
const HEAVY_CLIP = path.join(FIXTURES, "dashcam-viewer-corpus/MOV_0581.mp4");
const BATCH = "11111111-1111-4111-8111-111111111111";
const FRONT = "2026_0601_120000_F.MP4";
const REAR = "2026_0601_120000_R.MP4";
const GPX = Buffer.from(
    `<gpx><trkseg><trkpt lon="13.4" lat="52.5"><time>2026-06-01T12:00:00Z</time></trkpt><trkpt lat="52.6" lon="13.5"><time>2026-06-01T12:00:02Z</time></trkpt></trkseg></gpx>`,
);
const READING: AutomaticPlateReading = {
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

interface Harness {
    deps: Deps;
    owner: string;
    advance(ms: number): void;
    call(method: string, route: string, body?: unknown): Promise<Response>;
    upload(filename: string, bytes: Uint8Array, options?: UploadOptions): Promise<string>;
    pending(): Promise<{ id: string; status: string; failedSteps: string[] }[]>;
    processing(ids?: string[]): Promise<ProcessingView[]>;
    status(id: string): Promise<string | undefined>;
    drain(): Promise<void>;
}

interface UploadOptions {
    kind?: "original" | "sidecar";
    batchId?: string;
    expected?: string[];
}

// Every case runs ffmpeg and the GPS extractors on real files.
vi.setConfig({ testTimeout: 30_000 });

const dirs: string[] = [];

beforeEach(() => resetRateLimits());
afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A car 20 m ahead for the first four seconds. */
function carAhead(): VehicleScan {
    const view = vehicleView(1920, 1080);
    const w = (960 * 1.8) / 21.5;
    const box = { x: 960 - w / 2, y: 600, w, h: w * 0.8, kind: "car" as const, score: 0.8 };
    return { view, frames: Array.from({ length: 9 }, (_, i) => ({ t: i / 2, boxes: [box] })) };
}

const noAnalysis: VideoAnalyzer["analyze"] = async ({ width, height }) => ({ fps: 30, width, height, frames: [] });

function oneCar(width = 640, height = 360): Omit<VideoAnalysis, "videoId"> {
    const frame = emptyFrame(0.5);
    frame.vehicles.push({ id: "v1", box: [10, 20, 100, 80], confidence: 0.9, type: "van" });
    frame.lanes.push({
        id: "l1",
        direction: "same",
        style: "dashed",
        points: [
            [100, 300],
            [300, 200],
        ],
    });
    frame.roadMarkings = [
        {
            id: "m1",
            kind: "stop_line",
            points: [
                [100, 300],
                [500, 300],
            ],
            attributes: { status: "clear" },
        },
    ];
    return { fps: 30, width, height, frames: [frame] };
}

async function harness(
    reader: PlateReader["readOriginal"] = async () => [],
    scan: VehicleScanner["scan"] = async () => ({ view: vehicleView(1920, 1080), frames: [] }),
    analyze: VideoAnalyzer["analyze"] = noAnalysis,
): Promise<Harness> {
    const dir = await mkdtemp(path.join(tmpdir(), "dashbase-processing-"));
    dirs.push(dir);
    const env: Env = {
        databaseUrl: "postgres://unused",
        publicOrigin: "http://localhost:5173",
        cookieSecret: DEV_COOKIE_SECRET,
        cookieSecure: false,
        sessionTtlSec: 24 * 3600,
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
    let now = Date.parse("2026-06-01T12:00:00.000Z");
    const deps: Deps = {
        env,
        store: createMemoryStore(),
        storage: createFsStorage(async () => dir),
        storagePath: createStoragePathConfig({
            load: async () => dir,
            save: async () => {},
            validate: async () => {},
            seedDefault: true,
            defaultPath: () => dir,
        }),
        now: () => new Date(now),
        plates: { readOriginal: reader },
        vehicles: { scan },
        analyzer: { analyze },
    };
    const app = createApp(deps);
    let cookie = "";
    const call = async (method: string, route: string, body?: unknown): Promise<Response> =>
        app.request(route, {
            method,
            headers: { origin: env.publicOrigin, cookie, "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    const setup = await call("POST", "/api/setup", {
        email: "admin@example.com",
        username: "operator",
        password: "long-password",
    });
    cookie = (setup.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const owner = (await deps.store.findOperator())!.id;
    const advance = (ms: number): void => {
        now += ms;
    };
    return {
        deps,
        owner,
        advance,
        call,
        async upload(filename, bytes, options = {}) {
            advance(1000);
            const { kind = "original", batchId, expected } = options;
            const created = await call("POST", "/api/uploads", {
                filename,
                byteSize: bytes.byteLength,
                kind,
                batchId,
            });
            const { uploadId, assetId } = (await created.json()) as { uploadId: string; assetId: string };
            const put = await app.request(`/api/uploads/${uploadId}/part-data/1`, {
                method: "PUT",
                headers: { origin: env.publicOrigin, cookie },
                body: Buffer.from(bytes),
            });
            const { etag } = (await put.json()) as { etag: string };
            await call("POST", `/api/uploads/${uploadId}/parts`, { partNumber: 1, etag, size: bytes.byteLength });
            const done = await call("POST", `/api/uploads/${uploadId}/complete`, { batchId, expected });
            expect(done.status).toBe(200);
            return assetId;
        },
        async pending() {
            return ((await (await call("GET", "/api/assets?surface=pending")).json()) as { assets: [] }).assets;
        },
        async processing(ids = []) {
            const response = await call("GET", `/api/processing?ids=${ids.join(",")}`);
            return ((await response.json()) as { assets: ProcessingView[] }).assets;
        },
        async status(id) {
            return (await deps.store.getAssetById(id))?.status;
        },
        async drain() {
            for (let i = 0; i < 40; i += 1) {
                if ((await runDueJobs(deps, 1)) > 0) continue;
                advance(20_000);
                if ((await runDueJobs(deps, 1)) === 0) return;
            }
            throw new Error("jobs did not drain");
        },
    };
}

/** The same playable clip with a distinct hash. */
async function clip(tag = 0): Promise<Buffer> {
    return Buffer.concat([await readFile(CLIP), Buffer.from([0, 0, 0, 9, 0x66, 0x72, 0x65, 0x65, tag])]);
}

function states(view: ProcessingView | undefined): Record<string, string> {
    return Object.fromEntries((view?.steps ?? []).map(({ step, state }) => [step, state]));
}

function durations(view: ProcessingView | undefined): Record<string, number | undefined> {
    return Object.fromEntries((view?.steps ?? []).map(({ step, durationMs }) => [step, durationMs]));
}

describe("processing step durations", () => {
    it("stores how long each done step took and leaves out the wait in the queue", async () => {
        const h = await harness(
            async () => {
                h.advance(1840);
                return [READING];
            },
            async () => {
                h.advance(620);
                return carAhead();
            },
            async (input) => {
                h.advance(2400);
                return noAnalysis(input);
            },
        );
        h.deps.overlayGps = {
            readOverlay: async () => {
                h.advance(900);
                return [0, 1, 2].map((t) => ({ lat: 48.1 + t * 0.0001, lon: 11.5, t }));
            },
        };
        const id = await h.upload("clip.mp4", await clip());
        const { sha256, put } = h.deps.storage;
        h.deps.storage.sha256 = async (key) => {
            h.advance(150);
            return sha256.call(h.deps.storage, key);
        };
        h.deps.storage.put = async (key, body, contentType) => {
            h.advance(300);
            return put.call(h.deps.storage, key, body, contentType);
        };
        const upsert = h.deps.store.upsertGpsSummary;
        h.deps.store.upsertGpsSummary = async (input) => {
            h.advance(40);
            return upsert(input);
        };

        await runDueJobs(h.deps, 2);
        const early = (await h.processing())[0];
        expect(states(early).gps).toBe("waiting");
        expect(durations(early), "open and skipped steps have no duration").toEqual({
            probe: 150,
            poster: 300,
            gps: undefined,
            playback: undefined,
            plates: undefined,
            distance: undefined,
            analysis: undefined,
        });

        h.advance(60_000);
        await h.drain();
        const expected = { probe: 150, poster: 300, gps: 980, plates: 1840, distance: 620, analysis: 2400 };
        expect(durations((await h.processing([id]))[0])).toEqual({ ...expected, playback: undefined });
        expect((await h.deps.store.getAssetById(id))?.processingDurations).toEqual(expected);
    });

    it("measures the attempt that succeeds and gives failed steps no duration", async () => {
        let reads = 0;
        let seenWhileRunning: number | undefined | "unseen" = "unseen";
        const h = await harness(
            async () => {
                reads += 1;
                seenWhileRunning = durations((await h.processing())[0]).plates;
                h.advance(reads === 1 ? 5000 : 700);
                if (reads === 1) throw new Error("boom");
                return [];
            },
            async () => {
                h.advance(100);
                throw new Error("boom");
            },
        );
        const id = await h.upload("clip.mp4", await clip());
        await runDueJobs(h.deps, 4);
        const retrying = (await h.processing())[0];
        expect(states(retrying).plates).toBe("retrying");
        expect(durations(retrying).plates).toBeUndefined();
        await h.drain();
        expect(seenWhileRunning).toBeUndefined();
        const view = (await h.processing([id]))[0];
        expect(states(view).distance).toBe("failed");
        expect(durations(view)).toMatchObject({ plates: 700, distance: undefined });
    });

    it("keeps durations when steps are repaired and drops them with the steps", async () => {
        const h = await harness();
        const id = await h.upload(FRONT, await clip(), { batchId: BATCH, expected: [REAR] });
        await h.drain();
        const { store } = h.deps;
        await store.setProcessingSteps(id, { probe: "done", plates: "running" }, "merge", { probe: 120, plates: 50 });
        await settleProcessing(h.deps);
        const view = (await h.processing())[0];
        expect(states(view).plates).toBe("done");
        expect(durations(view)).toMatchObject({ probe: 120, plates: undefined });

        await store.setProcessingSteps(id, null, "replace");
        expect((await store.getAssetById(id))?.processingDurations).toBeNull();
    });

    it("reports no duration for steps finished before durations were stored", async () => {
        const h = await harness();
        const id = await h.upload("clip.mp4", await clip());
        await h.drain();
        await h.deps.store.setProcessingSteps(id, null, "replace");
        await h.deps.store.setProcessingSteps(id, { probe: "done", poster: "done" }, "replace");
        expect((await h.processing([id]))[0]?.steps).toEqual([
            { step: "probe", state: "done" },
            { step: "poster", state: "done" },
        ]);
    });
});

describe("processing before review", () => {
    it("lists a recording as pending only after GPS and plates have finished", async () => {
        let seenDuringPlates: string | undefined;
        const h = await harness(async () => {
            seenDuringPlates = states((await h.processing())[0]).plates;
            return [READING];
        });
        const id = await h.upload("clip.mp4", await clip());
        expect(states((await h.processing())[0])).toEqual({
            probe: "waiting",
            poster: "waiting",
            gps: "waiting",
            playback: "waiting",
            plates: "waiting",
            distance: "waiting",
            analysis: "waiting",
        });

        await runDueJobs(h.deps, 1);
        expect(states((await h.processing())[0])).toEqual({
            probe: "done",
            poster: "done",
            gps: "waiting",
            playback: "skipped",
            plates: "waiting",
            distance: "waiting",
            analysis: "waiting",
        });
        expect(await h.pending()).toEqual([]);

        await runDueJobs(h.deps, 1);
        expect(states((await h.processing())[0]).gps, "the overlay is still to be read").toBe("waiting");
        await runDueJobs(h.deps, 1);
        expect(states((await h.processing())[0]).gps, "no GPS counts as finished").toBe("skipped");
        expect(await h.pending()).toEqual([]);
        expect(await h.deps.store.listNotifications(h.owner)).toEqual([]);
        expect((await h.call("POST", `/api/assets/${id}/approve`, { description: "x" })).status).toBe(409);

        await runDueJobs(h.deps, 1);
        expect(seenDuringPlates).toBe("running");
        expect(await h.pending(), "the distance estimate is still open").toEqual([]);

        await runDueJobs(h.deps, 1);
        expect(await h.pending(), "the video analysis is still open").toEqual([]);

        await runDueJobs(h.deps, 1);
        expect((await h.pending()).map((asset) => asset.id)).toEqual([id]);
        expect(await h.processing()).toEqual([]);
        expect(states((await h.processing([id]))[0]).plates).toBe("done");
        expect(await h.deps.store.listPlateReadings(h.owner, id)).toHaveLength(1);
        expect((await h.deps.store.listNotifications(h.owner)).map((row) => row.kind)).toEqual(["asset.ready"]);
    });

    it("waits for the playback copy of a heavy recording", async () => {
        const h = await harness();
        const id = await h.upload("heavy.mp4", await readFile(HEAVY_CLIP));
        await runDueJobs(h.deps, 2);
        expect(states((await h.processing())[0]).playback).toBe("waiting");
        await runDueJobs(h.deps, 1);
        expect(states((await h.processing())[0]).playback).toBe("done");
        expect(await h.status(id)).toBe("processing");
        await h.drain();
        expect(await h.status(id)).toBe("ready");
    }, 60_000);

    it("releases a recording after a step fails for good and names that step", async () => {
        let reads = 0;
        const h = await harness(async () => {
            reads += 1;
            throw new Error("boom");
        });
        const id = await h.upload("clip.mp4", await clip());
        await runDueJobs(h.deps, 4);
        expect(states((await h.processing())[0]).plates).toBe("retrying");
        expect(await h.pending()).toEqual([]);
        await h.drain();
        expect(reads).toBe(3);
        expect(await h.pending()).toMatchObject([{ id, status: "ready", failedSteps: ["plates"] }]);
        expect(states((await h.processing([id]))[0]).plates).toBe("failed");
    });

    it("holds a recording until its following distance is stored", async () => {
        let seenDuringScan: string | undefined;
        const h = await harness(undefined, async () => {
            seenDuringScan = states((await h.processing())[0]).distance;
            expect(await h.pending()).toEqual([]);
            return carAhead();
        });
        const id = await h.upload("clip.mp4", await clip());
        await h.drain();
        expect(seenDuringScan).toBe("running");
        expect(states((await h.processing([id]))[0]).distance).toBe("done");
        const body = (await (await h.call("GET", `/api/assets/${id}/following-distance`)).json()) as {
            segments: { t: number; meters: number }[][];
        };
        expect(body.segments).toHaveLength(1);
        expect(body.segments[0]![0]).toMatchObject({ t: 0, meters: 20, x: 0.5 });
        expect((await h.call("GET", `/api/assets/${randomUUID()}/following-distance`)).status).toBe(404);
        expect((await createApp(h.deps).request(`/api/assets/${id}/following-distance`)).status).toBe(401);
    });

    it("releases a recording when the distance estimate keeps failing", async () => {
        let scans = 0;
        const h = await harness(
            async () => [READING],
            async () => {
                scans += 1;
                throw new Error("boom");
            },
        );
        const id = await h.upload("clip.mp4", await clip());
        await h.drain();
        expect(scans).toBe(3);
        expect(await h.pending()).toMatchObject([{ id, status: "ready", failedSteps: ["distance"] }]);
        expect(await h.deps.store.listPlateReadings(h.owner, id)).toHaveLength(1);
        expect(await (await h.call("GET", `/api/assets/${id}/following-distance`)).json()).toEqual({
            segments: [],
            vehicles: [],
        });
    });

    it("holds a recording until its video analysis is stored", async () => {
        let seenDuringAnalysis: string | undefined;
        const h = await harness(undefined, undefined, async () => {
            seenDuringAnalysis = states((await h.processing())[0]).analysis;
            expect(await h.pending()).toEqual([]);
            return oneCar();
        });
        const id = await h.upload("clip.mp4", await clip());
        await h.drain();
        expect(seenDuringAnalysis).toBe("running");
        expect(states((await h.processing([id]))[0]).analysis).toBe("done");
        const response = await h.call("GET", `/api/assets/${id}/video-analysis`);
        expect(response.headers.get("x-analysis-origin")).toBe("auto");
        expect(await response.json()).toEqual({ videoId: id, ...oneCar() });
        expect((await h.call("GET", `/api/assets/${randomUUID()}/video-analysis`)).status).toBe(404);
        expect((await createApp(h.deps).request(`/api/assets/${id}/video-analysis`)).status).toBe(401);
        expect(await h.deps.store.videoAnalysis(randomUUID(), id), "other accounts see nothing").toBeNull();
        expect(await h.deps.store.deleteVideoAnalysis(randomUUID(), id)).toBe(false);
    });

    it("releases a recording when the video analysis keeps failing", async () => {
        let runs = 0;
        const h = await harness(
            async () => [READING],
            async () => carAhead(),
            async () => {
                runs += 1;
                return { ...oneCar(), fps: -1 };
            },
        );
        const id = await h.upload("clip.mp4", await clip());
        await h.drain();
        expect(runs).toBe(2);
        expect(await h.pending()).toMatchObject([{ id, status: "ready", failedSteps: ["analysis"] }]);
        expect(await h.deps.store.listPlateReadings(h.owner, id)).toHaveLength(1);
        expect((await h.deps.store.followingDistance(h.owner, id)).segments).toHaveLength(1);
        expect(await (await h.call("GET", `/api/assets/${id}/video-analysis`)).json()).toMatchObject({
            videoId: id,
            frames: [],
        });
    });

    it("keeps an imported analysis until the owner drops it", async () => {
        let runs = 0;
        const h = await harness(undefined, undefined, async () => {
            runs += 1;
            return oneCar();
        });
        const id = await h.upload("clip.mp4", await clip());
        const route = `/api/assets/${id}/video-analysis`;
        const bad = await h.call("PUT", route, { ...oneCar(), frames: [{ t: 0, lanes: [{ id: "l1" }] }] });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toEqual({ error: "invalid_analysis", path: "frames[0].lanes[0].points" });

        const imported = { ...oneCar(1280, 720), videoId: "elsewhere" };
        expect((await h.call("PUT", route, imported)).status).toBe(200);
        await h.drain();
        expect(runs).toBe(0);
        const response = await h.call("GET", route);
        expect(response.headers.get("x-analysis-origin")).toBe("import");
        expect(await response.json()).toEqual({ ...imported, videoId: id });
        const auto = { analysis: { videoId: id, ...oneCar() }, origin: "auto" as const, version: ANALYSIS_VERSION };
        expect(await h.deps.store.putVideoAnalysis(h.owner, id, auto, h.deps.now().toISOString())).toBe(false);

        expect(await (await h.call("DELETE", route)).json()).toEqual({ queued: true });
        await h.drain();
        expect(runs).toBe(1);
        expect((await h.call("GET", route)).headers.get("x-analysis-origin")).toBe("auto");
    });

    it("uses the plates read before it to size a vehicle", async () => {
        const scan = carAhead();
        // A tall vehicle the detector calls a car has no class width.
        const w = (960 * 2) / 6.5;
        const box = { x: 960 - w / 2, y: 500, w, h: w * 1.2, kind: "car" as const, score: 0.8 };
        const frames = scan.frames.map(({ t }) => ({ t, boxes: [box] }));
        const plateW = (w * 0.52) / 2;
        const at = { x: 960 - plateW / 2, y: box.y + box.h * 0.6, w: plateW, h: plateW / 3 };
        const boxHistory = frames.map(({ t }) => ({ t, ...at }));
        const h = await harness(
            async () => [{ ...READING, startSec: 0, endSec: 4, trackId: "t1", boxHistory }],
            async () => ({ view: scan.view, frames }),
        );
        const id = await h.upload("clip.mp4", await clip());
        await runDueJobs(h.deps, 1);
        // The test clip is too small to carry a usable plate.
        await h.deps.store.updateAsset(id, { width: 1920, height: 1080 }, h.deps.now().toISOString());
        await h.drain();
        const stored = await h.deps.store.followingDistance(h.owner, id);
        expect(stored.vehicles).toHaveLength(1);
        expect(stored.vehicles[0]!.kind).toBe("car");
        expect(stored.segments[0]![0]).toMatchObject({ t: 0, meters: 5 });
    });

    it("measures the distance although the plate read failed", async () => {
        const h = await harness(
            async () => {
                throw new Error("boom");
            },
            async () => carAhead(),
        );
        const id = await h.upload("clip.mp4", await clip());
        await h.drain();
        expect((await h.deps.store.followingDistance(h.owner, id)).segments).toHaveLength(1);
    });

    it("measures the front camera and a confident rear camera of a capture", async () => {
        const h = await harness(undefined, async () => carAhead());
        const rear = await h.upload(REAR, await clip(1));
        const front = await h.upload(FRONT, await clip(2));
        const cabin = await h.upload("2026_0601_120000_I.MP4", await clip(3));
        await h.drain();
        const views = await h.processing([front, rear, cabin]);
        expect(states(views.find((view) => view.id === front)).distance).toBe("done");
        expect(states(views.find((view) => view.id === rear)).distance).toBe("done");
        expect(states(views.find((view) => view.id === cabin)).distance).toBe("skipped");
        expect((await h.deps.store.followingDistance(h.owner, front)).segments).toHaveLength(1);
        expect((await h.deps.store.followingDistance(h.owner, rear)).facing).toBe("rear");
        expect((await h.deps.store.followingDistance(h.owner, cabin)).segments).toEqual([]);
        expect(
            (await h.deps.store.followingDistance(randomUUID(), front)).segments,
            "other accounts see nothing",
        ).toEqual([]);
        const rearBody = (await (await h.call("GET", `/api/assets/${rear}/following-distance`)).json()) as {
            facing?: string;
            segments: unknown[];
        };
        expect(rearBody.facing).toBe("rear");
        expect(rearBody.segments).toHaveLength(1);
    });

    it("skips rear parking recordings and guessed rear channels", async () => {
        const h = await harness(undefined, async () => carAhead());
        const parked = await h.upload("2026_0601_120000_PR.MP4", await clip(1));
        const guessed = await h.upload("REC_20240601_120000_B.mp4", await clip(2));
        await h.drain();
        const views = await h.processing([parked, guessed]);
        expect(states(views.find((view) => view.id === parked)).distance).toBe("skipped");
        expect(states(views.find((view) => view.id === guessed)).distance).toBe("skipped");
    });

    it("retries GPS and releases the recording when it keeps failing", async () => {
        const h = await harness();
        const id = await h.upload("clip.mp4", await clip());
        await runDueJobs(h.deps, 1);
        let tries = 0;
        h.deps.store.upsertGpsSummary = async () => {
            tries += 1;
            throw new Error("write failed");
        };
        await h.drain();
        expect(tries).toBe(3);
        expect(await h.pending()).toMatchObject([{ id, status: "ready", failedSteps: ["gps"] }]);
    });

    it("releases the cameras of one capture together", async () => {
        const h = await harness(async () => [READING]);
        const rear = await h.upload(REAR, await clip(1));
        const front = await h.upload(FRONT, await clip(2));
        const other = await h.upload("other.mp4", await clip(3));
        await runDueJobs(h.deps, 10);
        expect(await h.status(rear)).toBe("processing");
        const views = await h.processing();
        expect(views.find((view) => view.id === rear)?.waitingFor).toBe("cameras");
        expect(views.find((view) => view.id === rear)?.group).toBe(views.find((view) => view.id === front)?.group);
        expect(await h.pending()).toEqual([]);
        const plates = (await (await h.call("GET", "/api/plates")).json()) as { plates: unknown[] };
        expect(plates.plates, "plates of held recordings stay hidden").toEqual([]);

        await runDueJobs(h.deps, 5);
        expect([await h.status(front), await h.status(rear)]).toEqual(["ready", "ready"]);
        expect(await h.status(other)).toBe("processing");
        expect((await h.pending()).map((asset) => asset.id)).toEqual([front]);
    });

    it("waits for a camera the browser still has queued", async () => {
        const h = await harness();
        const front = await h.upload(FRONT, await clip(1), { batchId: BATCH, expected: [REAR, "notes.exe"] });
        const other = await h.upload("other.mp4", await clip(2), { batchId: BATCH, expected: [REAR] });
        await h.drain();
        expect(await h.status(other), "an unrelated recording is not held").toBe("ready");
        expect(await h.status(front)).toBe("processing");
        expect((await h.processing())[0]?.waitingFor).toBe("upload");
        const rear = await h.upload(REAR, await clip(3), { batchId: BATCH, expected: [] });
        await runDueJobs(h.deps, 1);
        expect(await h.status(front)).toBe("processing");
        await h.drain();
        expect([await h.status(front), await h.status(rear)]).toEqual(["ready", "ready"]);
    });

    it("holds a VIOFO camera for its sibling with the next counter", async () => {
        const h = await harness();
        const sibling = "2025_0314_101500_004202I.MP4";
        const front = await h.upload("2025_0314_101500_004201F.MP4", await clip(1), {
            batchId: BATCH,
            expected: [sibling],
        });
        await h.drain();
        expect((await h.processing())[0]?.waitingFor).toBe("upload");
        const interior = await h.upload(sibling, await clip(2), { batchId: BATCH, expected: [] });
        const views = await h.processing();
        expect(views.map((view) => view.channel)).toEqual(["front", "interior"]);
        expect(views[0]?.group).toBe(views[1]?.group);
        await h.drain();
        expect([await h.status(front), await h.status(interior)]).toEqual(["ready", "ready"]);
        expect((await h.pending()).map((asset) => asset.id)).toEqual([front]);
    });

    it("waits for a camera that is uploading at the same time", async () => {
        const h = await harness();
        const rearBytes = await clip(2);
        await h.call("POST", "/api/uploads", {
            filename: REAR,
            byteSize: rearBytes.byteLength,
            kind: "original",
            batchId: BATCH,
        });
        const front = await h.upload(FRONT, await clip(1), { batchId: BATCH, expected: [REAR] });
        // A later completion of the same batch still names the camera in flight.
        await h.upload("other.mp4", await clip(3), { batchId: BATCH, expected: [FRONT, REAR] });
        await h.drain();
        expect(await h.status(front)).toBe("processing");
        expect((await h.processing())[0]?.waitingFor).toBe("upload");
    });

    it("stops waiting when the queue ends or goes silent", async () => {
        const h = await harness();
        const first = await h.upload(FRONT, await clip(1), { batchId: BATCH, expected: [REAR] });
        await h.drain();
        expect(await h.status(first)).toBe("processing");
        expect((await h.call("PUT", `/api/upload-batches/${BATCH}`, { expected: [] })).status).toBe(200);
        await runDueJobs(h.deps, 1);
        expect(await h.status(first)).toBe("ready");

        const second = await h.upload("20260601_130000_F.mp4", await clip(2), {
            batchId: BATCH,
            expected: ["20260601_130000_R.mp4"],
        });
        await h.drain();
        expect(await h.status(second)).toBe("processing");
        h.advance(UPLOAD_BATCH_LEASE_MS);
        await runDueJobs(h.deps, 1);
        expect(await h.status(second)).toBe("ready");
    });

    it("reads a GPS file that arrives after its recording", async () => {
        const h = await harness();
        const id = await h.upload("clip.mp4", await clip(), { batchId: BATCH, expected: ["track.gpx"] });
        await h.drain();
        expect(states((await h.processing())[0]).gps).toBe("skipped");
        await h.upload("track.gpx", GPX, { kind: "sidecar", batchId: BATCH, expected: [] });
        await h.drain();
        expect(await h.status(id)).toBe("ready");
        expect(states((await h.processing([id]))[0]).gps).toBe("done");
    });

    it("holds a failed camera with its group and processes it again on retry", async () => {
        const h = await harness();
        const rear = await h.upload(REAR, await clip(2), { batchId: BATCH, expected: [FRONT] });
        const key = (await h.deps.store.getAssetById(rear))!.storageKey;
        await h.deps.storage.delete(key);
        await h.drain();
        expect(states((await h.processing())[0]).probe).toBe("failed");
        expect(await h.status(rear)).toBe("processing");
        expect(await h.pending()).toEqual([]);

        const front = await h.upload(FRONT, await clip(1), { batchId: BATCH, expected: [] });
        await h.drain();
        expect([await h.status(front), await h.status(rear)]).toEqual(["ready", "failed"]);

        await h.deps.storage.put(key, await clip(2), "video/mp4");
        expect((await h.call("POST", `/api/assets/${rear}/retry`, {})).status).toBe(200);
        await h.drain();
        expect(await h.status(rear)).toBe("ready");
        expect(states((await h.processing([rear]))[0]).plates).toBe("done");
    });
});

describe("recordings from before tracked steps", () => {
    async function stored(h: Harness, filename: string, status: "processing" | "ready", tag: number) {
        const id = randomUUID();
        const bytes = await clip(tag);
        const at = h.deps.now().toISOString();
        await h.deps.storage.put(id, bytes, "video/mp4");
        await h.deps.store.insertAsset({
            id,
            userId: h.owner,
            filename,
            contentType: "video/mp4",
            byteSize: bytes.byteLength,
            storageKey: id,
            kind: "original",
            createdAt: at,
        });
        await h.deps.store.updateAsset(id, { status }, at);
        return (await h.deps.store.getAssetById(id))!;
    }

    it("leaves pending and approved recordings in place while they are read again", async () => {
        const h = await harness();
        const pending = await stored(h, FRONT, "ready", 1);
        const approved = await stored(h, "approved.mp4", "ready", 2);
        await h.deps.store.updateAsset(approved.id, { reviewStatus: "approved" }, h.deps.now().toISOString());
        await h.deps.store.enqueueJob(queuedJob(pending, "ingest", 5, h.deps.now().toISOString()));
        await backfillPlates(h.deps);
        const rear = await h.upload(REAR, await clip(3));
        await runDueJobs(h.deps, 2);
        expect((await h.pending()).map((asset) => asset.id)).toEqual([pending.id]);
        expect((await h.processing()).map((view) => view.id)).toEqual([rear]);

        // The new upload's plate read goes before the backfill of older recordings.
        await runDueJobs(h.deps, 6);
        expect(await h.status(rear)).toBe("ready");
        await h.drain();
        expect(await h.deps.store.getAssetById(approved.id)).toMatchObject({
            status: "ready",
            reviewStatus: "approved",
        });
        expect((await h.pending())[0]?.failedSteps).toEqual([]);
    });

    it("backfills the following distance of ready front and rear cameras once", async () => {
        let scans = 0;
        const h = await harness(undefined, async () => {
            scans += 1;
            return carAhead();
        });
        const at = h.deps.now().toISOString();
        const size = { width: 1920, height: 1080, durationSec: 60 };
        const front = await stored(h, FRONT, "ready", 1);
        const rear = await stored(h, REAR, "ready", 2);
        await h.deps.store.updateAsset(front.id, { ...size, reviewStatus: "approved" }, at);
        await h.deps.store.updateAsset(rear.id, size, at);
        await backfillDistance(h.deps);
        await backfillDistance(h.deps);
        await h.drain();
        expect(scans).toBe(2);
        expect((await h.deps.store.followingDistance(h.owner, front.id)).segments).toHaveLength(1);
        expect((await h.deps.store.followingDistance(h.owner, rear.id)).facing).toBe("rear");
        expect(await h.deps.store.getAssetById(front.id)).toMatchObject({ status: "ready", reviewStatus: "approved" });

        await backfillDistance(h.deps);
        await h.drain();
        expect(scans).toBe(2);
        await h.deps.store.putFollowingDistance(
            h.owner,
            front.id,
            { segments: [], vehicles: [] },
            DISTANCE_VERSION - 1,
            at,
        );
        await backfillDistance(h.deps);
        await h.drain();
        expect(scans, "an outdated estimate is measured again").toBe(3);
    });

    async function measurable(h: Harness, filename: string, tag: number, channel: string | null = null) {
        const { id } = await stored(h, filename, "ready", tag);
        await h.deps.store.updateAsset(id, { width: 1920, height: 1080, durationSec: 60, channel }, h.deps.now().toISOString());
        return (await h.deps.store.getAssetById(id))!;
    }

    it("keeps recordings with another stored channel out of the front estimate", async () => {
        let scans = 0;
        const h = await harness(undefined, async () => {
            scans += 1;
            return carAhead();
        });
        // Grouping puts a channel it does not know in the front slot, so only the stored channel rules it out.
        const others = ["rear", "interior", "side", "cabin"];
        for (const [i, channel] of others.entries()) {
            const asset = await measurable(h, `2026_0601_1${i}0000.MP4`, i, channel);
            expect(await distanceFacing(h.deps, asset), channel).toBeNull();
            expect(await enqueueDistance(h.deps, asset), channel).toBe(false);
        }
        await backfillDistance(h.deps);
        await h.drain();
        expect(scans).toBe(0);

        const unnamed = await measurable(h, "2026_0601_150000.MP4", 10);
        const front = await measurable(h, "2026_0601_160000.MP4", 11, "front");
        expect(await distanceFacing(h.deps, unnamed)).toBe("front");
        expect(await distanceFacing(h.deps, front)).toBe("front");
        expect(await distanceFacing(h.deps, await measurable(h, "2026_0601_170000_R.mp4", 12))).toBe("rear");
        await backfillDistance(h.deps);
        await h.drain();
        expect(scans).toBe(3);
    });

    it("skips parking recordings of the rear camera only", async () => {
        let scans = 0;
        const h = await harness(undefined, async () => {
            scans += 1;
            return carAhead();
        });
        const front = await measurable(h, "2026_0601_120000_PF.MP4", 1);
        const rear = await measurable(h, "2026_0601_120000_PR.MP4", 2);
        expect(await distanceFacing(h.deps, front)).toBe("front");
        expect(await distanceFacing(h.deps, rear)).toBeNull();
        await backfillDistance(h.deps);
        await h.drain();
        expect(scans).toBe(1);

        // An estimate stored before the facing was kept has none.
        const { segments, vehicles } = await h.deps.store.followingDistance(h.owner, front.id);
        await h.deps.store.putFollowingDistance(
            h.owner,
            front.id,
            { segments, vehicles },
            DISTANCE_VERSION,
            h.deps.now().toISOString(),
        );
        const body = (await (await h.call("GET", `/api/assets/${front.id}/following-distance`)).json()) as {
            facing?: string;
            segments: unknown[];
        };
        expect(body.facing).toBe("front");
        expect(body.segments).toHaveLength(1);
    });

    it("backfills the video analysis of front and rear cameras once", async () => {
        const seen: string[] = [];
        const h = await harness(undefined, undefined, async ({ facing }) => {
            seen.push(facing);
            return oneCar();
        });
        const at = h.deps.now().toISOString();
        const size = { width: 1920, height: 1080, durationSec: 60 };
        const front = await stored(h, "2025_0314_101500_004201F.MP4", "ready", 1);
        const rear = await stored(h, "2025_0314_101500_004202R.MP4", "ready", 2);
        const cabin = await stored(h, "2025_0314_101500_004203I.MP4", "ready", 3);
        for (const asset of [front, rear, cabin]) await h.deps.store.updateAsset(asset.id, size, at);
        await backfillAnalysis(h.deps);
        await backfillAnalysis(h.deps);
        await h.drain();
        expect(seen.sort()).toEqual(["front", "rear"]);

        const analysis = { videoId: front.id, ...oneCar() };
        const old = ANALYSIS_VERSION - 1;
        await h.deps.store.putVideoAnalysis(h.owner, front.id, { analysis, origin: "auto", version: old }, at);
        await h.deps.store.putVideoAnalysis(h.owner, rear.id, { analysis, origin: "import", version: old }, at);
        await backfillAnalysis(h.deps);
        await h.drain();
        expect(seen, "only the outdated automatic analysis runs again").toEqual(["front", "rear", "front"]);
    });

    it("analyzes the original and keeps the playback copy in reserve", async () => {
        const seen: { path: string; fallbackPath?: string }[] = [];
        const h = await harness(undefined, undefined, async (input) => {
            seen.push(input);
            return oneCar();
        });
        const asset = await stored(h, "clip.mp4", "ready", 1);
        const copy = `${asset.id}.playback.mp4`;
        await h.deps.storage.put(copy, await clip(2), "video/mp4");
        const patch = { width: 3840, height: 2160, durationSec: 60, playbackStorageKey: copy };
        await h.deps.store.updateAsset(asset.id, patch, h.deps.now().toISOString());
        await backfillAnalysis(h.deps);
        await h.drain();
        expect(seen).toHaveLength(1);
        expect(seen[0]!.path).toBe(await h.deps.storage.localPath!(asset.storageKey));
        expect(seen[0]!.fallbackPath).toBe(await h.deps.storage.localPath!(copy));
    });

    it("finishes recordings stuck in processing", async () => {
        const h = await harness();
        const at = h.deps.now().toISOString();
        const queued = await stored(h, "queued.mp4", "processing", 1);
        await h.deps.store.enqueueJob(queuedJob(queued, "ingest", 5, at));
        const orphan = await stored(h, "orphan.mp4", "processing", 2);
        const broken = await stored(h, "broken.mp4", "processing", 3);
        await h.deps.store.enqueueJob({ ...queuedJob(broken, "ingest", 5, at), status: "failed", lastError: "x" });
        const crashing = await stored(h, "crashing.mp4", "processing", 4);
        await h.deps.store.enqueueJob({ ...queuedJob(crashing, "ingest", 5, at), attempts: 5 });
        h.advance(120_000);
        await h.drain();
        expect(await h.status(queued.id)).toBe("ready");
        expect(await h.status(orphan.id)).toBe("ready");
        expect(await h.status(broken.id)).toBe("failed");
        expect(await h.status(crashing.id)).toBe("failed");
        expect(states((await h.processing([orphan.id]))[0]).plates).toBe("done");
    });
});
