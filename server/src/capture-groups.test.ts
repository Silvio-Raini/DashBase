import { describe, expect, it } from "vitest";
import { captureGroups, collapseCaptureGroups, pickPreferredChannel } from "./capture-groups.js";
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

describe("VIOFO captures with per-camera counters", () => {
    const clip = (filename: string, partial: Partial<AssetRow> = {}): AssetRow =>
        asset({ id: filename, filename, recordedAt: null, ...partial });
    const grouped = (...rows: AssetRow[]): string[][] =>
        captureGroups(rows).map((group) => group.members.map((member) => `${group.slots.get(member.id)}`));

    it("groups front and interior with consecutive counters", () => {
        const interior = clip("2025_0314_101500_004202I.MP4", { channel: "interior" });
        const front = clip("2025_0314_101500_004201F.MP4", { channel: "front", durationSec: 180.03 });
        expect(collapseCaptureGroups([interior, front]).map((row) => row.id)).toEqual([front.id]);
        expect(grouped(interior, front)).toEqual([["front", "interior"]]);
    });

    it("groups front, rear and interior of one moment", () => {
        expect(
            grouped(
                clip("2025_0314_101500_004203I.MP4"),
                clip("2025_0314_101500_004202R.MP4"),
                clip("2025_0314_101500_004201F.MP4"),
            ),
        ).toEqual([["front", "rear", "interior"]]);
    });

    it("groups parking clips and keeps them apart from driving clips", () => {
        const rows = [
            clip("2025_0314_101500_004211PF.MP4", { durationSec: 45 }),
            clip("2025_0314_101500_004212PR.MP4", { durationSec: 45 }),
            clip("2025_0314_101500_004213PI.MP4", { durationSec: 45 }),
            clip("2025_0314_101500_004210F.MP4"),
        ];
        expect(grouped(...rows)).toEqual([["front", "rear", "interior"], ["front"]]);
    });

    it("ignores far apart counters", () => {
        expect(grouped(clip("2025_0314_101500_000120F.MP4"), clip("2025_0314_101500_090877R.MP4"))).toEqual([
            ["front", "rear"],
        ]);
    });

    it("keeps consecutive clips of one drive separate", () => {
        const rows = [
            clip("2025_0314_101500_004201F.MP4"),
            clip("2025_0314_101500_004202I.MP4"),
            clip("2025_0314_101800_004203F.MP4"),
            clip("2025_0314_101800_004204I.MP4"),
        ];
        expect(collapseCaptureGroups(rows).map((row) => row.id)).toEqual([rows[0]!.id, rows[2]!.id]);
    });

    it("tolerates a small start difference across a grid boundary", () => {
        expect(grouped(clip("2025_0314_101514_004201F.MP4"), clip("2025_0314_101516_004202R.MP4"))).toEqual([
            ["front", "rear"],
        ]);
    });

    it("groups cameras uploaded in different batches", () => {
        expect(
            grouped(
                clip("2025_0314_101500_004201F.MP4", { batchId: "one" }),
                clip("2025_0314_101500_004202R.MP4", { batchId: "two" }),
            ),
        ).toEqual([["front", "rear"]]);
    });

    it("groups clips of a reset camera clock", () => {
        expect(grouped(clip("1999_1130_120000_000001PF.MP4"), clip("1999_1130_120000_000002PI.MP4"))).toEqual([
            ["front", "interior"],
        ]);
    });

    it("never groups recordings of different accounts", () => {
        expect(
            grouped(
                clip("2025_0314_101500_004201F.MP4", { userId: "u1" }),
                clip("2025_0314_101500_004202R.MP4", { userId: "u2" }),
            ),
        ).toEqual([["front"], ["rear"]]);
    });

    it("shows a usable camera when the front camera failed", () => {
        const front = clip("2025_0314_101500_004201F.MP4", { status: "failed", durationSec: null });
        const rear = clip("2025_0314_101500_004202R.MP4");
        expect(collapseCaptureGroups([front, rear]).map((row) => row.id)).toEqual([rear.id]);
    });
});

describe("other cameras", () => {
    it("groups 70mai and BlackVue pairs", () => {
        const rows = [
            "NO20260101-120000-000001F.MP4",
            "NO20260101-120000-000001B.MP4",
            "20260101_120000_NF.mp4",
            "20260101_120000_NR.mp4",
        ].map((filename) => asset({ id: filename, filename }));
        expect(collapseCaptureGroups(rows).map((row) => row.id)).toEqual([rows[0]!.id, rows[2]!.id]);
    });

    it("keeps undated recordings apart", () => {
        const rows = ["a.mp4", "b.mp4"].map((filename) => asset({ id: filename, filename, recordedAt: null }));
        expect(collapseCaptureGroups(rows)).toHaveLength(2);
    });
});
