import { describe, expect, it } from "vitest";
import type { GpsRecord } from "../parsers/types.js";
import {
    libraryRouteTracks,
    pointsForVisibleCut,
    recordsForVisibleCut,
    storedCut,
    visibleDurationSec,
} from "./visible-cut.js";

function record(unixSeconds: number): GpsRecord {
    return {
        unixSeconds,
        active: true,
        lat: 52,
        lon: 13,
        bearingDeg: 0,
        speedMs: 0,
        accelXg: 0,
        accelYg: 0,
        accelZg: 0,
        mp4Filename: "clip.mp4",
    };
}

describe("storedCut", () => {
    it("returns the saved range when it is shorter than the file", () => {
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: 8 })).toEqual({ startSec: 2, endSec: 8 });
    });

    it("treats a range that covers the file as no cut", () => {
        expect(storedCut(12, { trimStartSec: 0, trimEndSec: 12 })).toBeNull();
        expect(storedCut(12, { trimStartSec: 0.02, trimEndSec: 11.97 })).toBeNull();
    });

    it("ignores a missing or too-short end", () => {
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: null })).toBeNull();
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: 2.1 })).toBeNull();
    });
});

describe("visibleDurationSec", () => {
    it("shows the cut length in the library", () => {
        expect(visibleDurationSec({ durationSec: 12, overlay: { trimStartSec: 2, trimEndSec: 8 } })).toBe(6);
    });

    it("keeps the original length when no cut is stored", () => {
        expect(visibleDurationSec({ durationSec: 12, overlay: {} })).toBe(12);
        expect(visibleDurationSec({ durationSec: null })).toBeNull();
    });
});

describe("recordsForVisibleCut", () => {
    it("keeps the cut and shifts it onto the trip clock", () => {
        const records = [record(1_000), record(1_001), record(1_002), record(1_003)];
        expect(recordsForVisibleCut(records, 1_000, { startSec: 1, endSec: 2 }).map((row) => row.unixSeconds)).toEqual([
            1_000, 1_001,
        ]);
    });

    it("drops fixes outside the stored range", () => {
        const records = [record(1_000.2), record(1_002.8)];
        expect(recordsForVisibleCut(records, 1_000, { startSec: 1, endSec: 2 })).toEqual([]);
    });
});

describe("pointsForVisibleCut", () => {
    it("keeps the stored range of an overview track", () => {
        const points = [
            { lat: 52, lon: 13, t: 0 },
            { lat: 52.1, lon: 13.1, t: 1 },
            { lat: 52.2, lon: 13.2, t: 2 },
            { lat: 52.3, lon: 13.3, t: 3 },
        ];
        expect(pointsForVisibleCut(points, { startSec: 1, endSec: 2 }).map((point) => point.t)).toEqual([1, 2]);
    });

    it("leaves the track unchanged when no cut is stored", () => {
        const points = [
            { lat: 52, lon: 13, t: 0 },
            { lat: 52.1, lon: 13.1, t: 3 },
        ];
        expect(pointsForVisibleCut(points, null)).toEqual(points);
    });
});

describe("libraryRouteTracks", () => {
    it("clips each overview route to its asset cut", () => {
        const tracks = [
            {
                assetId: "clip",
                points: [
                    { lat: 52, lon: 13, t: 0 },
                    { lat: 52.1, lon: 13.1, t: 1 },
                    { lat: 52.2, lon: 13.2, t: 2 },
                    { lat: 52.3, lon: 13.3, t: 3 },
                ],
            },
        ];
        const assets = [{ id: "clip", durationSec: 3, overlay: { trimStartSec: 1, trimEndSec: 2 } }];
        expect(libraryRouteTracks(tracks, assets)[0]?.points.map((point) => point.t)).toEqual([1, 2]);
    });
});
