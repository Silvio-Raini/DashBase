import { describe, expect, it, vi } from "vitest";
import type { RgbImage } from "./image.js";
import { predictLaneChange } from "./lane-change.js";
import { addManeuvers, writeManeuvers } from "./maneuvers.js";
import { layoutOf } from "./road-layout.js";
import { findSolidLines } from "./solid-lines.js";
import { type DenseSource, findTurnSignals, SIGNAL_FPS, type VehicleBlink } from "./turn-signals.js";
import { type AnalysisBox, type AnalysisFrame, type AnalysisPoint, emptyFrame, type LaneStyle } from "./types.js";
import { checkAnalysis } from "./validate.js";

const W = 1600;
const H = 900;
const size = { width: W, height: H, facing: "front" as const };
const HORIZON = 0.5;
/** Width of a lane and of a car per share of the frame height below the horizon. */
const LANE = 1.5;
const CAR = 0.82;
const DEPTH = 0.2;

/** A point `lanes` lane widths right of the own car's middle. */
const ground = (lanes: number, depth: number): AnalysisPoint => [
    Math.round((0.5 + lanes * LANE * depth) * W),
    Math.round((HORIZON + depth) * H),
];
const line = (id: string, lanes: number, style: LaneStyle) => ({
    id,
    style,
    points: [ground(lanes, Math.min(0.45, 0.3 / Math.abs(lanes))), ground(lanes, 0.15), ground(lanes, 0.08)],
});

function car(lanes: number, depth = DEPTH): AnalysisBox {
    const [x, bottom] = ground(lanes, depth);
    const w = CAR * depth * W;
    const h = w * 0.82;
    return [Math.round(x - w / 2), Math.round(bottom - h), Math.round(w), Math.round(h)];
}

/** Three lanes; the line left of the own lane has `style`. */
function scene(count: number, at: ((i: number) => number) | null, style: LaneStyle = "solid"): AnalysisFrame[] {
    return Array.from({ length: count }, (_, i) => ({
        ...emptyFrame(i / 2),
        lanes: [
            { ...line("l1", -0.5, style), direction: "same" as const },
            { ...line("l2", 0.5, "dashed"), direction: "same" as const },
        ],
        roadMarkings: [{ ...line("l0", -1.5, "solid"), kind: "lane_line" }],
        vehicles: at ? [{ id: "v1", type: "car" as const, box: car(at(i)), confidence: 0.9 }] : [],
    }));
}

const statuses = (frames: AnalysisFrame[]) => {
    const found = findSolidLines(layoutOf(frames, size));
    return frames.map((_, i) => found.get(i)?.find((l) => l.id === "l1")?.status);
};

const blink = (direction: VehicleBlink["direction"], start = 1, end = 5): VehicleBlink => ({
    vehicleId: "v1",
    start,
    end,
    direction,
    confidence: 0.9,
    lamps: [{ x: direction === "left" ? 0.05 : 0.85, y: 0.5, w: 0.1, h: 0.1 }],
});

describe("findSolidLines", () => {
    it("reports the solid line between lanes and leaves out the edge of the road", () => {
        const found = findSolidLines(
            layoutOf(
                scene(8, () => 0),
                size,
            ),
        ).get(3)!;
        expect(found.map((l) => [l.id, l.status])).toEqual([["l1", "normal"]]);
        expect(found[0]!.points).toEqual(line("l1", -0.5, "solid").points);
    });

    it("ignores dashed lines", () => {
        expect(
            findSolidLines(
                layoutOf(
                    scene(8, () => -0.5, "dashed"),
                    size,
                ),
            ).size,
        ).toBe(0);
    });

    it("reads solid lines from road markings", () => {
        const frames = scene(8, () => 0).map((f) => ({
            ...f,
            lanes: f.lanes.slice(1),
            roadMarkings: [{ ...line("m1", -0.5, "solid"), kind: "double_solid_line" }],
        }));
        expect(findSolidLines(layoutOf(frames, size)).get(2)?.[0]?.id).toBe("m1");
    });

    it("takes traffic beyond a line as proof of a lane there", () => {
        const frames = scene(12, () => -1).map((f) => ({ ...f, roadMarkings: [] }));
        expect(statuses(frames)[5]).toBe("normal");
    });

    it("warns while a vehicle nears the line and marks the crossing", () => {
        const frames = scene(20, (i) => Math.max(-1, -Math.max(0, i - 4) * 0.1));
        const seen = statuses(frames);
        expect(seen[1]).toBe("normal");
        expect(seen.indexOf("warning")).toBeGreaterThan(0);
        expect(seen.indexOf("warning")).toBeLessThan(seen.indexOf("violation"));
        expect(seen[9]).toBe("violation");
        const box = findSolidLines(layoutOf(frames, size)).get(9)![0]!.crossingBox!;
        const [x, y] = ground(-0.5, DEPTH);
        expect(x).toBeGreaterThan(box[0]);
        expect(x).toBeLessThan(box[0] + box[2]);
        expect(y).toBeGreaterThan(box[1]);
        expect(y).toBeLessThan(box[1] + box[3]);
    });

    it("warns when a vehicle signals toward the line", () => {
        const frames = scene(14, () => 0);
        writeManeuvers(frames, layoutOf(frames, size), [blink("left")]);
        expect(frames[6]!.solidLines![0]!.status).toBe("warning");
        expect(frames[13]!.solidLines![0]!.status).toBe("normal");
    });
});

describe("predictLaneChange", () => {
    const predict = (frames: AnalysisFrame[], side: "left" | "right") => {
        const layout = layoutOf(frames, size);
        const vehicle = layout.vehicles[0]!;
        return predictLaneChange(layout, vehicle, side, vehicle.samples);
    };

    it("leads from the vehicle into the lane on the signaled side", () => {
        const change = predict(
            scene(12, () => 0, "dashed"),
            "left",
        ).get(5)!;
        expect(change.targetLaneDirection).toBe("left");
        const [startX, startY] = change.pathPoints[0]!;
        expect(startX).toBeCloseTo(W / 2, -1);
        expect(startY).toBe(ground(0, DEPTH)[1]);
        const [endX, endY] = change.pathPoints[change.pathPoints.length - 1]!;
        expect(endY).toBeLessThan(startY);
        expect(endX).toBeCloseTo(ground(-1, endY / H - HORIZON)[0], -1);
        expect(change.targetZone.length).toBeGreaterThanOrEqual(3);
    });

    it("expects a lane beyond a dashed line even without a further line", () => {
        expect(
            predict(
                scene(12, () => 0),
                "right",
            ).get(5)?.targetLaneDirection,
        ).toBe("right");
    });

    it("predicts nothing where the road ends", () => {
        expect(
            predict(
                scene(12, () => -1),
                "left",
            ).size,
        ).toBe(0);
    });

    it("predicts nothing while the vehicle moves the other way", () => {
        expect(
            predict(
                scene(12, (i) => -0.3 + i * 0.06),
                "left",
            ).size,
        ).toBe(0);
    });

    it("ends once the vehicle has entered the target lane", () => {
        const frames = scene(24, (i) => -Math.min(1, Math.max(0, i - 6) * 0.15), "dashed");
        const changes = predict(frames, "left");
        expect(changes.has(2)).toBe(true);
        expect(changes.has(20)).toBe(false);
    });
});

describe("writeManeuvers", () => {
    it("writes valid entries for the frames of the episode", () => {
        const frames = scene(14, () => 0);
        writeManeuvers(frames, layoutOf(frames, size), [blink("right")]);
        expect(frames[0]!.turnSignals).toBeUndefined();
        const signal = frames[4]!.turnSignals![0]!;
        expect(signal).toMatchObject({ vehicleId: "v1", direction: "right", isActive: true, durationSec: 4 });
        expect(signal.vehicleBox).toEqual(frames[4]!.vehicles[0]!.box);
        expect(signal.blinkerBox[0]).toBeGreaterThan(W / 2);
        expect(signal.laneChange?.targetLaneDirection).toBe("right");
        expect(checkAnalysis({ fps: 30, width: W, height: H, frames }, "a")).toMatchObject({ isValid: true });
    });

    it("gives hazard lights one entry per lamp and no lane change", () => {
        const frames = scene(14, () => 0);
        const lamps = [
            { x: 0.05, y: 0.5, w: 0.1, h: 0.1 },
            { x: 0.85, y: 0.5, w: 0.1, h: 0.1 },
        ];
        writeManeuvers(frames, layoutOf(frames, size), [{ ...blink("hazard"), lamps }]);
        const signals = frames[4]!.turnSignals!;
        expect(signals.map((s) => s.id)).toEqual(["ts1", "ts2"]);
        expect(signals.some((s) => s.laneChange)).toBe(false);
    });

    it("keeps a lamp seen in two overlapping boxes on the smaller vehicle", () => {
        const frames = scene(14, () => 0);
        const [x, y, w, h] = car(0);
        const big: AnalysisBox = [x - 400, y - 100, 400 + w / 2, h + 200];
        for (const f of frames) f.vehicles.push({ id: "v2", type: "car", box: big, confidence: 0.9 });
        const own = blink("left");
        const borrowed: VehicleBlink = {
            ...blink("right"),
            vehicleId: "v2",
            lamps: [{ x: (400 + 0.05 * w) / big[2], y: (100 + 0.5 * h) / big[3], w: 0.05, h: 0.05 }],
        };
        writeManeuvers(frames, layoutOf(frames, size), [borrowed, own]);
        expect(frames[4]!.turnSignals!.map((s) => s.vehicleId)).toEqual(["v1"]);
    });
});

describe("findTurnSignals", () => {
    const view = { width: 800, height: 450 };
    const frames = scene(12, () => 0).map((f) => ({ ...f, t: f.t + 20 }));
    const [bx, by, bw, bh] = car(0).map((v) => v / 2) as AnalysisBox;

    const source = (asked: number[]): DenseSource =>
        async function* (part, width, _height, count) {
            asked.push(part.startSec);
            const { top, height } = part.rows;
            for (let i = 0; i < count; i += 1) {
                const isLit = ((part.startSec + i / SIGNAL_FPS) * 1.5) % 1 < 0.5;
                const image: RgbImage = { data: new Uint8Array(width * height * 3).fill(60), width, height };
                for (let y = 0; y < bh; y += 1) {
                    for (let x = 0; x < bw; x += 1) {
                        const [u, v] = [x / bw, y / bh];
                        const gray = v > 0.1 && v < 0.35 && u > 0.2 && u < 0.8 ? 30 : 100 + ((x >> 4) % 3) * 15;
                        const isLamp = u > 0.08 && u < 0.2 && v > 0.5 && v < 0.62;
                        const rgb = isLamp ? (isLit ? [250, 170, 40] : [110, 50, 40]) : [gray, gray, gray];
                        image.data.set(rgb, ((Math.round(by) + y - top) * width + Math.round(bx) + x) * 3);
                    }
                }
                yield image;
            }
        };

    it("watches the vehicle in a dense pass that starts where it appears", async () => {
        const asked: number[] = [];
        const found = await findTurnSignals(layoutOf(frames, size), view, source(asked));
        expect(asked).toEqual([20]);
        expect(found.map((b) => [b.vehicleId, b.direction])).toEqual([["v1", "left"]]);
    });

    it("keeps the solid lines when the dense pass fails", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const copy = structuredClone(frames);
        const failing: DenseSource = async function* () {
            yield* [];
            throw new Error("decode failed");
        };
        await addManeuvers(copy, size, { size: view, source: failing });
        expect(copy[3]!.solidLines).toHaveLength(1);
        expect(copy[3]!.turnSignals).toBeUndefined();
        log.mockRestore();
    });
});
