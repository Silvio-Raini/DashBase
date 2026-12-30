import { describe, expect, it } from "vitest";
import { trackDistanceM } from "./gps-text.js";
import { buildSummary } from "./summary.js";
import { createMemoryStore } from "./store/memory.js";
import type { AssetRow, GpsPoint } from "./store/types.js";

function asset(partial: Partial<AssetRow> & Pick<AssetRow, "id" | "filename">): AssetRow {
    return {
        userId: "u1",
        folderId: null,
        tripId: null,
        kind: "original",
        contentType: "video/mp4",
        byteSize: 8,
        storageKey: partial.filename,
        sha256: null,
        status: "ready",
        error: null,
        durationSec: 12,
        width: null,
        height: null,
        recordedAt: "2026-06-01T12:00:00.000Z",
        cameraLabel: null,
        channel: null,
        hasGps: false,
        distanceM: null,
        maxSpeedMps: null,
        posterStorageKey: null,
        playbackStorageKey: null,
        playbackByteSize: null,
        reviewStatus: "pending",
        description: "",
        overlay: {},
        parentAssetId: null,
        batchId: "batch-1",
        visibility: "private",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
        ...partial,
    };
}

function track(seconds: number): GpsPoint[] {
    return Array.from({ length: seconds + 1 }, (_, t) => ({ lat: 52, lon: 9 + t * 0.001, t }));
}

describe("buildSummary", () => {
    it("counts a multi-camera capture once and keeps preferred-camera metrics", () => {
        const front = asset({
            id: "f",
            filename: "2026_0601_120000_F.MP4",
            channel: "front",
            reviewStatus: "approved",
            durationSec: 12,
            overlay: { trimStartSec: 2, trimEndSec: 8 },
            hasGps: true,
            distanceM: 1000,
        });
        const rear = asset({
            id: "r",
            filename: "2026_0601_120000_R.MP4",
            channel: "rear",
            reviewStatus: "approved",
            durationSec: 40,
            overlay: { trimStartSec: 0, trimEndSec: 40 },
            hasGps: true,
            distanceM: 5000,
        });
        const summary = buildSummary({
            assets: [rear, front],
            tracks: new Map([
                ["f", track(12)],
                ["r", track(40)],
            ]),
            plateReadings: [],
            trips: 0,
            favorites: 0,
            playlists: 0,
        });
        expect(summary.videos).toBe(1);
        expect(summary.uploaded).toBe(1);
        expect(summary.durationSec).toBe(6);
        expect(summary.averageDurationSec).toBe(6);
        expect(summary.withGps).toBe(1);
        expect(summary.distanceM).toBeCloseTo(
            trackDistanceM(track(12).filter((point) => point.t >= 2 && point.t <= 8)),
        );
        expect(summary.bytes).toBe(16);
    });

    it("uses stored duration when no cut is saved and skips missing duration in the mean", () => {
        const timed = asset({
            id: "a",
            filename: "2026_0601_120000_F.MP4",
            reviewStatus: "approved",
            durationSec: 10,
        });
        const unknown = asset({
            id: "b",
            filename: "2026_0601_130000_F.MP4",
            reviewStatus: "approved",
            durationSec: null,
            recordedAt: "2026-06-01T13:00:00.000Z",
        });
        const summary = buildSummary({
            assets: [timed, unknown],
            tracks: new Map(),
            plateReadings: [],
            trips: 0,
            favorites: 0,
            playlists: 0,
        });
        expect(summary.videos).toBe(2);
        expect(summary.durationSec).toBe(10);
        expect(summary.averageDurationSec).toBe(10);
        expect(summary.distanceM).toBeNull();
    });

    it("returns a null average when every library duration is missing", () => {
        const summary = buildSummary({
            assets: [
                asset({
                    id: "a",
                    filename: "clip.mp4",
                    reviewStatus: "approved",
                    durationSec: null,
                }),
            ],
            tracks: new Map(),
            plateReadings: [],
            trips: 0,
            favorites: 0,
            playlists: 0,
        });
        expect(summary.averageDurationSec).toBeNull();
        expect(summary.durationSec).toBe(0);
    });

    it("sums full-track distance when the library has no cut", () => {
        const points = track(3);
        const summary = buildSummary({
            assets: [
                asset({
                    id: "a",
                    filename: "clip.mp4",
                    reviewStatus: "approved",
                    hasGps: true,
                    distanceM: 42,
                }),
            ],
            tracks: new Map([["a", points]]),
            plateReadings: [],
            trips: 0,
            favorites: 0,
            playlists: 0,
        });
        expect(summary.distanceM).toBe(42);
        expect(summary.withGps).toBe(1);
    });

    it("counts a pending front and rear capture as one group", () => {
        const summary = buildSummary({
            assets: [
                asset({
                    id: "pend-f",
                    filename: "2026_0601_120000_F.MP4",
                    channel: "front",
                    status: "ready",
                }),
                asset({
                    id: "pend-r",
                    filename: "2026_0601_120000_R.MP4",
                    channel: "rear",
                    status: "ready",
                }),
            ],
            tracks: new Map(),
            plateReadings: [],
            trips: 0,
            favorites: 0,
            playlists: 0,
        });
        expect(summary.pending).toBe(1);
        expect(summary.uploaded).toBe(1);
        expect(summary.videos).toBe(0);
    });

    it("counts pending, processing, failed and playlists without double-counting cameras", () => {
        const summary = buildSummary({
            assets: [
                asset({
                    id: "up-f",
                    filename: "2026_0601_110000_F.MP4",
                    channel: "front",
                    status: "uploading",
                }),
                asset({
                    id: "up-r",
                    filename: "2026_0601_110000_R.MP4",
                    channel: "rear",
                    status: "processing",
                }),
                asset({
                    id: "pend-f",
                    filename: "2026_0601_120000_F.MP4",
                    channel: "front",
                    status: "ready",
                }),
                asset({
                    id: "pend-r",
                    filename: "2026_0601_120000_R.MP4",
                    channel: "rear",
                    status: "ready",
                }),
                asset({
                    id: "fail",
                    filename: "broken.mp4",
                    status: "failed",
                    byteSize: 99,
                }),
            ],
            tracks: new Map(),
            plateReadings: [],
            trips: 2,
            favorites: 3,
            playlists: 4,
        });
        // Failed originals stay on the pending surface, so pending is the
        // collapsed ready pair plus the failed file.
        expect(summary.uploaded).toBe(3);
        expect(summary.processing).toBe(1);
        expect(summary.pending).toBe(2);
        expect(summary.failed).toBe(1);
        expect(summary.videos).toBe(0);
        expect(summary.bytes).toBe(32);
        expect(summary.playlists).toBe(4);
        expect(summary.trips).toBe(2);
        expect(summary.favorites).toBe(3);
    });
});

describe("memory store summary", () => {
    it("reads capture groups, visible duration and cut GPS distance from stored rows", async () => {
        const store = createMemoryStore();
        const at = "2026-06-01T12:00:00.000Z";
        const front = await store.insertAsset({
            id: "00000000-0000-4000-8000-0000000000f1",
            userId: "u1",
            filename: "2026_0601_120000_F.MP4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: "front.mp4",
            kind: "original",
            createdAt: at,
        });
        const rear = await store.insertAsset({
            id: "00000000-0000-4000-8000-0000000000b1",
            userId: "u1",
            filename: "2026_0601_120000_R.MP4",
            contentType: "video/mp4",
            byteSize: 8,
            storageKey: "rear.mp4",
            kind: "original",
            createdAt: at,
        });
        await store.updateAsset(
            front.id,
            {
                status: "ready",
                durationSec: 12,
                channel: "front",
                reviewStatus: "approved",
                overlay: { trimStartSec: 1, trimEndSec: 3 },
            },
            at,
        );
        await store.updateAsset(
            rear.id,
            {
                status: "ready",
                durationSec: 12,
                channel: "rear",
                reviewStatus: "approved",
                overlay: { trimStartSec: 1, trimEndSec: 3 },
            },
            at,
        );
        const points = track(12);
        await store.upsertGpsSummary({
            id: "00000000-0000-4000-8000-0000000000g1",
            userId: "u1",
            assetId: front.id,
            pointCount: points.length,
            startedAt: at,
            endedAt: null,
            distanceM: trackDistanceM(points),
            maxSpeedMps: null,
            createdAt: at,
            points,
            telemetryVersion: 1,
        });
        await store.insertCollection({
            id: "00000000-0000-4000-8000-0000000000c1",
            userId: "u1",
            name: "Tour",
            visibility: "private",
            createdAt: at,
        });
        const summary = await store.summary("u1");
        expect(summary.videos).toBe(1);
        expect(summary.uploaded).toBe(1);
        expect(summary.durationSec).toBe(2);
        expect(summary.averageDurationSec).toBe(2);
        expect(summary.playlists).toBe(1);
        expect(summary.withGps).toBe(1);
        expect(summary.distanceM).toBeCloseTo(trackDistanceM(points.filter((point) => point.t >= 1 && point.t <= 3)));
        expect(summary.bytes).toBe(16);
        expect(summary.recent).toHaveLength(2);
        expect(summary.routePlaces.countries).toEqual([{ code: "DE", count: 1 }]);
        expect(summary.platePlaces).toEqual({ cities: [], countries: [] });
    });

    it("ranks plate origins once per capture group", async () => {
        const store = createMemoryStore();
        const at = "2026-06-01T12:00:00.000Z";
        const add = async (id: string, filename: string, channel: string, numbers: string[]) => {
            await store.insertAsset({
                id,
                userId: "u1",
                filename,
                contentType: "video/mp4",
                byteSize: 8,
                storageKey: filename,
                kind: "original",
                createdAt: at,
            });
            await store.updateAsset(id, { status: "ready", durationSec: 12, channel, reviewStatus: "approved" }, at);
            for (const number of numbers) {
                await store.insertManualPlateReading(
                    "u1",
                    id,
                    { number, country: "DE", city: null, startSec: 0, endSec: 1, boxX: 1, boxY: 1, boxW: 10, boxH: 10 },
                    at,
                );
            }
        };
        await add("front", "2026_0601_120000_F.MP4", "front", ["NI AB 101", "NI AB 102", "H CD 201"]);
        await add("rear", "2026_0601_120000_R.MP4", "rear", ["NI AB 103", "H CD 202"]);
        await add("later", "2026_0601_130000_F.MP4", "front", ["NI AB 101"]);
        const summary = await store.summary("u1");
        expect(summary.platePlaces.cities.map((row) => [row.nameDe, row.count])).toEqual([
            ["Landkreis Nienburg/Weser", 2],
            ["Region Hannover", 1],
        ]);
        expect(summary.platePlaces.countries).toEqual([{ code: "DE", count: 2 }]);
    });
});
