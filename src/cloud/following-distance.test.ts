import { describe, expect, it } from "vitest";
import {
    distanceAt,
    distanceLabelAt,
    readDistanceFacing,
    readDistanceSegments,
    readVehicleTracks,
    roundedDistance,
    vehiclesAt,
} from "./following-distance.js";

const at = (t: number, meters: number, x = 0.5, y = 0.7) => ({ t, meters, x, y });

const SEGMENTS = [
    [at(1, 10), at(2, 12, 0.6, 0.6), at(3, 16)],
    [at(10, 30), at(12, 30)],
];
const metersAt = (t: number) => distanceAt(SEGMENTS, t)?.meters ?? null;

describe("distanceAt", () => {
    it("interpolates inside a segment", () => {
        expect(metersAt(1)).toBeCloseTo(10);
        expect(metersAt(1.5)).toBeCloseTo(11);
        expect(metersAt(2.5)).toBeCloseTo(14);
        expect(metersAt(11)).toBeCloseTo(30);
        expect(distanceAt(SEGMENTS, 1.5)!.x).toBeCloseTo(0.55);
        expect(distanceAt(SEGMENTS, 1.5)!.y).toBeCloseTo(0.65);
    });

    it("holds the last value briefly", () => {
        expect(metersAt(3.2)).toBeCloseTo(16);
    });

    it("is unknown outside every segment", () => {
        for (const t of [0, 3.6, 6, 20]) expect(metersAt(t), `at ${t}`).toBeNull();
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

describe("readDistanceFacing", () => {
    it("reads the rear camera and treats a missing field as front", () => {
        expect(readDistanceFacing({ facing: "rear" })).toBe("rear");
        expect(readDistanceFacing({ facing: "front" })).toBe("front");
        expect(readDistanceFacing({})).toBe("front");
        expect(readDistanceFacing(null)).toBe("front");
    });
});

describe("readDistanceSegments", () => {
    it("keeps valid samples and drops the rest", () => {
        expect(readDistanceSegments({ segments: SEGMENTS })).toEqual(SEGMENTS);
        expect(readDistanceSegments({})).toEqual([]);
        expect(readDistanceSegments(null)).toEqual([]);
        expect(
            readDistanceSegments({
                segments: [
                    7,
                    [
                        { ...at(1, 3), t: "1" },
                        { t: 1, meters: 3 },
                    ],
                    [at(1, 5), at(0, 5), null],
                ],
            }),
        ).toEqual([[at(1, 5)]]);
    });
});

describe("distanceLabelAt", () => {
    const label = { w: 100, h: 20 };
    const area = { w: 800, h: 450 };

    it("centers the label on the line", () => {
        expect(distanceLabelAt({ x: 400, y: 450 }, { x: 420, y: 250 }, label, area)).toEqual({ x: 360, y: 340 });
    });

    it("puts the label beside a short line and keeps it inside the picture", () => {
        const place = distanceLabelAt({ x: 400, y: 450 }, { x: 400, y: 430 }, label, area);
        expect(place.x).toBeGreaterThan(400);
        expect(place.y + label.h).toBeLessThanOrEqual(area.h);
        const edge = distanceLabelAt({ x: 790, y: 600 }, { x: 790, y: 300 }, label, area);
        expect(edge.x + label.w).toBeLessThanOrEqual(area.w);
        expect(edge.y + label.h).toBeLessThanOrEqual(area.h);
    });
});

describe("vehicle tracks", () => {
    const tracks = readVehicleTracks({
        vehicles: [
            {
                kind: "car",
                samples: [
                    [1, 0.2, 0.4, 0.2, 0.2],
                    [2, 0.4, 0.4, 0.4, 0.2],
                ],
            },
            {
                kind: "bus",
                samples: [
                    [10, 0, 0, 0.1, 0.1],
                    [20, 0, 0, 0.1, 0.1],
                ],
            },
        ],
    });

    it("moves a box between samples and holds the last one briefly", () => {
        expect(tracks.map(({ kind }) => kind)).toEqual(["car", "bus"]);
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
                    { kind: "car", samples: [[0, 1]] },
                    { samples: [[1, 0, 0, 0.5, 0.5]] },
                    {
                        kind: "car",
                        samples: [
                            [1, 0, 0, 0.5, 0.5],
                            [0, 0, 0, 0.5, 0.5],
                            [2, 0, 0, 0, 1],
                            [3, "x", 0, 1, 1],
                        ],
                    },
                ],
            }),
        ).toEqual([{ kind: "car", samples: [[1, 0, 0, 0.5, 0.5]] }]);
    });
});
