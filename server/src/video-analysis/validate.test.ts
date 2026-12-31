import { describe, expect, it } from "vitest";
import { emptyFrame } from "./types.js";
import { checkAnalysis, compactFrames } from "./validate.js";

const base = { fps: 30, width: 1920, height: 1080 };
const check = (frame: object) => checkAnalysis({ ...base, frames: [{ t: 1, ...frame }] }, "asset");
const pathOf = (frame: object) => {
    const result = check(frame);
    return result.isValid ? null : result.path;
};
const car = { id: "v1", box: [10, 20, 30, 40], confidence: 0.9, type: "car" };
const line = {
    id: "l1",
    points: [
        [0, 1000],
        [900, 600],
    ],
    direction: "same",
    style: "solid",
};

describe("checkAnalysis", () => {
    it("accepts every category and fills in the missing ones", () => {
        const frame = {
            t: 1,
            pedestrians: [{ id: "p1", box: [1, 2, 3, 4], confidence: 0.5 }],
            cyclists: [{ id: "c1", box: [1, 2, 3, 4], confidence: 0.5 }],
            vehicles: [car],
            trafficSigns: [{ id: "s1", box: [1, 2, 3, 4], confidence: 0.5, label: "speed_50" }],
            trafficLights: [{ id: "tl1", box: [1, 2, 3, 4], confidence: 0.5, state: "green" }],
            lanes: [line],
        };
        expect(checkAnalysis({ ...base, videoId: "other", frames: [frame, { t: 2 }] }, "asset")).toEqual({
            isValid: true,
            analysis: { videoId: "asset", ...base, frames: [frame, emptyFrame(2)] },
        });
    });

    it("keeps solid lines and turn signals through storage", () => {
        const solidLines = [{ id: "sl1", points: line.points, status: "violation", crossingBox: [100, 900, 80, 40] }];
        const signal = {
            id: "ts1",
            vehicleId: "v1",
            vehicleBox: [880, 560, 260, 190],
            blinkerBox: [885, 650, 32, 24],
            direction: "left",
            isActive: true,
            confidence: 0.91,
            durationSec: 4.5,
            laneChange: {
                targetLaneDirection: "left",
                pathPoints: [
                    [980, 710],
                    [710, 580],
                ],
                targetZone: [
                    [620, 560],
                    [780, 560],
                    [740, 720],
                ],
            },
        };
        const result = check({ solidLines, turnSignals: [signal] });
        if (!result.isValid) throw new Error(result.path);
        const stored = compactFrames(result.analysis.frames);
        expect(stored).toEqual([{ t: 1, solidLines, turnSignals: [signal] }]);
        expect(checkAnalysis({ ...base, frames: stored }, "asset")).toEqual(result);
        expect(pathOf({ turnSignals: [{ ...signal, laneChange: null }] })).toBeNull();
        expect(pathOf({ turnSignals: [{ ...signal, direction: "up" }] })).toBe("frames[0].turnSignals[0].direction");
        expect(pathOf({ solidLines: [{ ...solidLines[0], status: "bad" }] })).toBe("frames[0].solidLines[0].status");
    });

    it("keeps road markings of any kind through storage", () => {
        const marking = {
            id: "y1",
            kind: "yield_line",
            shape: "polygon",
            points: [
                [0, 0],
                [10, 0],
                [5, 10],
            ],
            confidence: 0.8,
            attributes: { status: "warning", hasConflict: true, count: 3 },
        };
        const result = check({ drivableArea: marking.points, roadMarkings: [marking] });
        if (!result.isValid) throw new Error(result.path);
        expect(result.analysis.frames[0]!.roadMarkings).toEqual([marking]);
        const stored = compactFrames(result.analysis.frames);
        expect(stored).toEqual([{ t: 1, drivableArea: marking.points, roadMarkings: [marking] }]);
        expect(pathOf({ drivableArea: [[0, 0]] })).toBe("frames[0].drivableArea");
        expect(checkAnalysis({ ...base, frames: stored }, "asset")).toEqual(result);
    });

    it("keeps stop, yield and construction lines through storage", () => {
        const stopLines = [
            {
                id: "st1",
                points: [
                    [420, 860],
                    [1380, 860],
                ],
                status: "violation",
                confidence: 0.93,
            },
        ];
        const yieldLines = [
            {
                id: "yl1",
                type: "shark_teeth",
                points: [
                    [510, 790],
                    [1290, 790],
                ],
                status: "warning",
                confidence: 0.87,
            },
        ];
        const constructionLines = [
            {
                id: "cl1",
                points: [
                    [680, 1000],
                    [820, 740],
                    [930, 560],
                ],
                hasConflictWithLegacyMarking: true,
                conflictZone: [
                    [660, 1000],
                    [800, 740],
                    [950, 560],
                ],
                confidence: 0.9,
            },
        ];
        const result = check({ stopLines, yieldLines, constructionLines });
        if (!result.isValid) throw new Error(result.path);
        const stored = compactFrames(result.analysis.frames);
        expect(stored).toEqual([{ t: 1, stopLines, yieldLines, constructionLines }]);
        expect(pathOf({ stopLines: [{ ...stopLines[0], status: "bad" }] })).toBe("frames[0].stopLines[0].status");
        expect(pathOf({ yieldLines: [{ ...yieldLines[0], type: "solid" }] })).toBe("frames[0].yieldLines[0].type");
    });

    it("tolerates what detectors commonly produce", () => {
        const result = check({
            vehicles: [{ ...car, id: 7, type: "tram", box: [-10, 20, 30, 40], extra: true }],
            trafficLights: [{ id: "t", box: [0, 0, 5, 5], confidence: 1 }],
        });
        if (!result.isValid) throw new Error(result.path);
        const frame = result.analysis.frames[0]!;
        expect(frame.vehicles).toEqual([{ id: "7", type: "other", box: [0, 20, 20, 40], confidence: 0.9 }]);
        expect(frame.trafficLights[0]!.state).toBe("unknown");
    });

    it("names the first invalid field", () => {
        expect(checkAnalysis(null, "a")).toEqual({ isValid: false, path: "" });
        expect(checkAnalysis({ ...base, fps: 0, frames: [] }, "a")).toEqual({ isValid: false, path: "fps" });
        expect(checkAnalysis({ ...base, frames: [{ t: 2 }, { t: 2 }] }, "a")).toEqual({
            isValid: false,
            path: "frames[1].t",
        });
        expect(pathOf({ vehicles: [{ ...car, box: [1, 2, 3] }] })).toBe("frames[0].vehicles[0].box");
        expect(pathOf({ vehicles: [{ ...car, confidence: 2 }] })).toBe("frames[0].vehicles[0].confidence");
        expect(pathOf({ vehicles: [car, car] })).toBe("frames[0].vehicles[1].id");
        expect(pathOf({ trafficLights: [{ ...car, state: "blue" }] })).toBe("frames[0].trafficLights[0].state");
        expect(pathOf({ lanes: [{ ...line, direction: "left" }] })).toBe("frames[0].lanes[0].direction");
        expect(pathOf({ lanes: [{ ...line, shape: "polygon" }] })).toBe("frames[0].lanes[0].points");
        expect(pathOf({ roadMarkings: [{ ...line, kind: "Stop Line" }] })).toBe("frames[0].roadMarkings[0].kind");
        expect(pathOf({ roadMarkings: [{ ...line, kind: "x", attributes: { a: {} } }] })).toBe(
            "frames[0].roadMarkings[0].attributes.a",
        );
        expect(pathOf({ trafficSigns: [{ ...car, label: "a\u0000b" }] })).toBe("frames[0].trafficSigns[0].label");
    });
});
