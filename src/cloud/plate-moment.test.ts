import { describe, expect, it } from "vitest";
import { buildTripTimeline, groupTrips, type Trip, type VideoCandidate } from "../trips.js";
import { buildCloudSession, type CloudSessionAsset } from "./cloud-session.js";
import { locatePlate, type PlateLocation, type PlateMomentSource } from "./plate-moment.js";

function asset(id: string, overrides: Partial<CloudSessionAsset> = {}): CloudSessionAsset {
    return {
        id,
        filename: `${id}.mp4`,
        contentType: "video/mp4",
        byteSize: 1000,
        durationSec: 60,
        recordedAt: "2026-01-03T10:00:00.000Z",
        channel: "front",
        ...overrides,
    };
}

async function tripsOf(...assets: CloudSessionAsset[]): Promise<Trip[]> {
    return groupTrips(await buildCloudSession(assets));
}

function from(id: string, extra: Partial<PlateMomentSource> = {}): PlateMomentSource {
    return { isSource: (candidate: VideoCandidate) => candidate.file.name === `${id}.mp4`, ...extra };
}

/** Same shape presentCloudTrip leaves behind. */
function cut(trip: Trip, startSec: number, endSec: number): Trip {
    const frame = trip.frames[0]!;
    frame.durationSec = endSec - startSec;
    frame.wallDurationSec = frame.durationSec;
    frame.mediaOffsetSec = { front: startSec, rear: startSec };
    trip.timeline = buildTripTimeline(trip.frames);
    return trip;
}

function expectAt(location: PlateLocation, contentSec: number, channel = "front"): void {
    expect(location.kind).toBe("located");
    if (location.kind !== "located") return;
    expect(location.contentSec).toBeCloseTo(contentSec);
    expect(location.channel).toBe(channel);
}

describe("locatePlate", () => {
    it("returns the second a reading starts", async () => {
        const trips = await tripsOf(asset("a"));
        expectAt(locatePlate(trips, { startSec: 12.5, endSec: 15 }, from("a")), 12.5);
        expectAt(locatePlate(trips, { startSec: 0, endSec: 0 }, from("a")), 0);
    });

    it("reports readings without a usable time", async () => {
        const trips = await tripsOf(asset("a"));
        for (const startSec of [undefined, null, Number.NaN, -1]) {
            expect(locatePlate(trips, { startSec, endSec: 5 }, from("a")), String(startSec)).toEqual({
                kind: "untimed",
            });
        }
    });

    it("counts from the start of a presented cut", async () => {
        const trips = [cut((await tripsOf(asset("a")))[0]!, 20, 40)];
        expectAt(locatePlate(trips, { startSec: 25, endSec: 27 }, from("a")), 5);
        expectAt(locatePlate(trips, { startSec: 18, endSec: 23 }, from("a")), 0);
        expect(locatePlate(trips, { startSec: 5, endSec: 8 }, from("a"))).toEqual({ kind: "outside" });
        expect(locatePlate(trips, { startSec: 45, endSec: 48 }, from("a"))).toEqual({ kind: "outside" });
    });

    it("respects playback bounds on the full timeline", async () => {
        const trips = await tripsOf(asset("a"));
        const source = from("a", { window: { startSec: 10, endSec: 30 } });
        expectAt(locatePlate(trips, { startSec: 12, endSec: 14 }, source), 12);
        expect(locatePlate(trips, { startSec: 2, endSec: 4 }, source)).toEqual({ kind: "outside" });
    });

    it("finds the camera that recorded the plate", async () => {
        const trips = await tripsOf(asset("a"), asset("b", { channel: "rear" }));
        expect(trips).toHaveLength(1);
        expectAt(locatePlate(trips, { startSec: 30, endSec: 31 }, from("b")), 30, "rear");
    });

    it("offsets a following camera by the drift between cameras", async () => {
        const trips = await tripsOf(asset("a"), asset("b", { channel: "rear" }));
        trips[0]!.frames[0]!.channels.rear!.driftLeadSec = 2;
        const span = { startSec: 30, endSec: 31 };
        expectAt(locatePlate(trips, span, from("b", { masterFor: () => "front" })), 32, "rear");
        expectAt(locatePlate(trips, span, from("b", { masterFor: (_, channel) => channel })), 30, "rear");
    });

    it("places a later clip after the earlier one", async () => {
        const trips = await tripsOf(asset("a"), asset("b", { recordedAt: "2026-01-03T10:01:00.000Z" }));
        expect(trips).toHaveLength(1);
        expectAt(locatePlate(trips, { startSec: 10, endSec: 11 }, from("b")), 70);
    });

    it("keeps a reading on the last instant of the file", async () => {
        const trips = await tripsOf(asset("a"));
        expectAt(locatePlate(trips, { startSec: 60, endSec: 60 }, from("a")), 60);
    });

    it("reports a recording that is not on the timeline", async () => {
        const trips = await tripsOf(asset("a"));
        expect(locatePlate(trips, { startSec: 3 }, from("missing"))).toEqual({ kind: "outside" });
    });
});
