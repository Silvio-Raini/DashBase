import { describe, expect, it } from "vitest";
import {
    distanceAt,
    readDistanceSegments,
    readVehicleTracks,
    roundedDistance,
    vehiclesAt,
} from "./following-distance.js";

const SEGMENTS = [
    [
        { t: 1, meters: 10 },
        { t: 2, meters: 12 },
        { t: 3, meters: 16 },
    ],
    [
        { t: 10, meters: 30 },
        { t: 12, meters: 30 },
    ],
];

describe("distanceAt", () => {
    it("interpolates inside a segment", () => {
        expect(distanceAt(SEGMENTS, 1)).toBeCloseTo(10);
        expect(distanceAt(SEGMENTS, 1.5)).toBeCloseTo(11);
        expect(distanceAt(SEGMENTS, 2.5)).toBeCloseTo(14);
        expect(distanceAt(SEGMENTS, 11)).toBeCloseTo(30);
    });

    it("holds the last value briefly", () => {
        expect(distanceAt(SEGMENTS, 3.2)).toBeCloseTo(16);
    });

    it("is unknown outside every segment", () => {
        for (const t of [0, 3.6, 6, 20]) expect(distanceAt(SEGMENTS, t), `at ${t}`).toBeNull();
        expect(distanceAt([], 1)).toBeNull();
    });
});

describe("roundedDistance", () => {
    it("rounds to whole meters and keeps a shown value steady", () => {
        expect(roundedDistance(12.4, null)).toBe(12);
        expect(roundedDistance(12.6, 12)).toBe(12);
        expect(roundedDistance(12.8, 12)).toBe(13);
    });
});

describe("readDistanceSegments", () => {
    it("keeps valid samples and drops the rest", () => {
        expect(readDistanceSegments({ segments: SEGMENTS })).toEqual(SEGMENTS);
        expect(readDistanceSegments({})).toEqual([]);
        expect(readDistanceSegments(null)).toEqual([]);
        expect(
            readDistanceSegments({
                segments: [7, [{ t: "1", meters: 3 }], [{ t: 1, meters: 5 }, { t: 0, meters: 5 }, null]],
            }),
        ).toEqual([[{ t: 1, meters: 5 }]]);
    });
});

describe("vehicle tracks", () => {
    const tracks = readVehicleTracks({
        vehicles: [
            [
                [1, 0.2, 0.4, 0.2, 0.2],
                [2, 0.4, 0.4, 0.4, 0.2],
            ],
            [
                [10, 0, 0, 0.1, 0.1],
                [20, 0, 0, 0.1, 0.1],
            ],
        ],
    });

    it("moves a box between samples and holds the last one briefly", () => {
        const [box] = vehiclesAt(tracks, 1.5);
        expect(box!.x).toBeCloseTo(0.3);
        expect(box!.w).toBeCloseTo(0.3);
        expect(vehiclesAt(tracks, 2.2)).toEqual([{ x: 0.4, y: 0.4, w: 0.4, h: 0.2 }]);
    });

    it("shows nothing outside a track or across a long gap", () => {
        for (const t of [0.5, 2.6, 15]) expect(vehiclesAt(tracks, t), `at ${t}`).toEqual([]);
    });

    it("drops malformed samples", () => {
        expect(readVehicleTracks({ segments: [] })).toEqual([]);
        expect(
            readVehicleTracks({
                vehicles: [
                    3,
                    [[0, 1]],
                    [
                        [1, 0, 0, 0.5, 0.5],
                        [0, 0, 0, 0.5, 0.5],
                        [2, 0, 0, 0, 1],
                        [3, "x", 0, 1, 1],
                    ],
                ],
            }),
        ).toEqual([[[1, 0, 0, 0.5, 0.5]]]);
    });
});
