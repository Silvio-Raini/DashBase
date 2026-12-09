import { describe, expect, it } from "vitest";
import { isRemoteSource, remoteSourceUrl, sourceByteSize } from "../remote-source.js";
import { groupTrips } from "../trips.js";
import { buildCloudSession, canStreamCloudSession, type CloudSessionAsset } from "./cloud-session.js";

function asset(overrides: Partial<CloudSessionAsset>): CloudSessionAsset {
    return {
        id: "a1",
        filename: "2024_0613_124039_F.MP4",
        contentType: "video/mp4",
        byteSize: 1_000_000,
        durationSec: 180,
        recordedAt: "2024-06-13T12:40:39.000Z",
        channel: "front",
        hasGps: false,
        ...overrides,
    };
}

describe("canStreamCloudSession", () => {
    it("needs a start time and a duration for every recording", () => {
        expect(canStreamCloudSession([asset({})])).toBe(true);
        expect(canStreamCloudSession([asset({ durationSec: null })])).toBe(false);
        expect(canStreamCloudSession([asset({ recordedAt: null })])).toBe(false);
        expect(canStreamCloudSession([])).toBe(false);
    });
});

describe("buildCloudSession", () => {
    it("builds streamed candidates that share one frame per capture", async () => {
        const candidates = await buildCloudSession([
            asset({}),
            asset({ id: "a2", filename: "2024_0613_124039_R.MP4", channel: "rear" }),
        ]);
        expect(candidates.map((candidate) => candidate.channel)).toEqual(["front", "rear"]);
        const front = candidates[0]!;
        expect(isRemoteSource(front.file)).toBe(true);
        expect(remoteSourceUrl(front.file)).toBe("/api/assets/a1/content");
        expect(sourceByteSize(front.file)).toBe(1_000_000);
        expect(front.startUtc).toBe(Date.parse("2024-06-13T12:40:39.000Z") / 1000);

        const trips = groupTrips(candidates);
        expect(trips).toHaveLength(1);
        expect(Object.keys(trips[0]!.frames[0]!.channels).sort()).toEqual(["front", "rear"]);
        expect(trips[0]!.totalBytes).toBe(2_000_000);
    });

    it("gives unlabelled siblings distinct channels", async () => {
        const candidates = await buildCloudSession([
            asset({ channel: null }),
            asset({ id: "a2", filename: "2024_0613_124039_R.MP4", channel: null }),
        ]);
        expect(candidates.map((candidate) => candidate.channel)).toEqual(["front", "rear"]);
    });
});
