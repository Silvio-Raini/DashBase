import { describe, expect, it } from "vitest";
import { collapseCaptureGroups, pickPreferredChannel } from "./capture-groups.js";
import type { AssetRow } from "./store/types.js";

function asset(partial: Partial<AssetRow> & Pick<AssetRow, "id" | "filename">): AssetRow {
    return {
        userId: "u1",
        folderId: null,
        tripId: null,
        kind: "original",
        contentType: "video/mp4",
        byteSize: 1,
        storageKey: partial.filename,
        sha256: null,
        status: "ready",
        error: null,
        durationSec: 180,
        width: null,
        height: null,
        recordedAt: "2024-06-13T12:40:39.000Z",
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

describe("collapseCaptureGroups", () => {
    it("keeps one row per Viofo capture and prefers front", () => {
        const rear = asset({ id: "r", filename: "2024_0613_124039_R.MP4", channel: "rear" });
        const front = asset({ id: "f", filename: "2024_0613_124039_F.MP4", channel: "front" });
        const other = asset({
            id: "o",
            filename: "2024_0613_130000_F.MP4",
            channel: "front",
            recordedAt: "2024-06-13T13:00:00.000Z",
        });
        expect(collapseCaptureGroups([rear, front, other]).map((row) => row.id)).toEqual(["f", "o"]);
    });

    it("falls back to rear when front is missing", () => {
        const rear = asset({ id: "r", filename: "2024_0613_124039_R.MP4", channel: "rear" });
        const interior = asset({ id: "i", filename: "2024_0613_124039_I.MP4", channel: "interior" });
        expect(pickPreferredChannel([interior, rear]).id).toBe("r");
    });

    it("does not merge exports with originals", () => {
        const original = asset({ id: "f", filename: "2024_0613_124039_F.MP4", channel: "front" });
        const exported = asset({
            id: "e",
            filename: "2024_0613_124039_F.MP4",
            kind: "export",
            channel: "front",
            reviewStatus: "approved",
        });
        expect(collapseCaptureGroups([original, exported]).map((row) => row.id)).toEqual(["f", "e"]);
    });
});
