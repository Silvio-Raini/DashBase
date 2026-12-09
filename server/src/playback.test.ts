import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Deps } from "./deps.js";
import { playbackProfile } from "./playback.js";
import type { AssetRow } from "./store/types.js";
import { streamStored } from "./stream-response.js";

function asset(partial: Partial<AssetRow>): AssetRow {
    return {
        id: "a1",
        userId: "u1",
        folderId: null,
        tripId: null,
        parentAssetId: null,
        kind: "original",
        filename: "2026_0907_115055_022545F.MP4",
        contentType: "video/mp4",
        byteSize: 700_000_000,
        sha256: null,
        storageKey: "original.mp4",
        posterStorageKey: null,
        playbackStorageKey: null,
        playbackByteSize: null,
        status: "ready",
        error: null,
        durationSec: 180,
        width: 3840,
        height: 2160,
        recordedAt: null,
        cameraLabel: null,
        channel: "front",
        hasGps: false,
        distanceM: null,
        maxSpeedMps: null,
        reviewStatus: "pending",
        description: "",
        overlay: {},
        batchId: null,
        visibility: "private",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
        ...partial,
    };
}

describe("playback copies", () => {
    it("streams 1080p for the front camera and 720p for the others", () => {
        expect(playbackProfile(asset({}))?.maxHeight).toBe(1080);
        expect(playbackProfile(asset({ channel: "rear", height: 1440 }))?.maxHeight).toBe(720);
    });

    it("skips recordings that already stream lightly", () => {
        expect(playbackProfile(asset({ width: 1920, height: 1080, byteSize: 135_000_000 }))).toBeNull();
        expect(playbackProfile(asset({ width: 1920, height: 1080, byteSize: 500_000_000 }))).not.toBeNull();
        expect(playbackProfile(asset({ contentType: "application/gpx+xml" }))).toBeNull();
    });

    it("serves the copy for playback and the original for downloads", async () => {
        const opened: string[] = [];
        const deps = {
            storage: {
                async open(key: string) {
                    opened.push(key);
                    return { body: new Blob([new Uint8Array(4)]).stream(), contentLength: 4, status: 200 };
                },
            },
        } as unknown as Deps;
        const row = asset({ playbackStorageKey: "original.mp4.playback.mp4", playbackByteSize: 4 });
        const app = new Hono();
        app.get("/play", (c) => streamStored(c, deps, row, { download: false, playback: true }));
        app.get("/download", (c) => streamStored(c, deps, row, { download: true, playback: true }));
        app.get("/content", (c) => streamStored(c, deps, row, { download: false, playback: false }));
        expect((await app.request("/play")).headers.get("content-type")).toBe("video/mp4");
        await app.request("/download");
        await app.request("/content");
        expect(opened).toEqual(["original.mp4.playback.mp4", "original.mp4", "original.mp4"]);
    });
});
