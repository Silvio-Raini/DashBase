import { describe, expect, it } from "vitest";
import {
    CAMERA_TO_BUMPER_M,
    CAR_WIDTH_M,
    estimateFollowingDistance,
    FOCAL_PER_WIDTH,
    HEAVY_WIDTH_M,
    type VehicleBox,
    type VehicleFrame,
    type VehicleView,
} from "./estimate.js";
import { readSegments } from "./segments.js";

const VIEW: VehicleView = { width: 1920, height: 1080, region: { x: 384, y: 158.4, w: 1152, h: 921.6 } };

interface Placement extends Partial<VehicleBox> {
    /** Distance from the bumper. */
    meters?: number;
    offsetM?: number;
    widthM?: number;
    shape?: number;
}

function vehicle({ meters = 15, offsetM = 0, widthM = CAR_WIDTH_M, shape = 0.8, ...rest }: Placement = {}): VehicleBox {
    const w = (FOCAL_PER_WIDTH * VIEW.width * widthM) / (meters + CAMERA_TO_BUMPER_M);
    const h = w * shape;
    const cx = VIEW.width / 2 + (offsetM / widthM) * w;
    return { x: cx - w / 2, y: 800 - h, w, h, kind: "car", score: 0.7, ...rest };
}

function frames(at: (t: number, i: number) => VehicleBox[], seconds = 6, fps = 2): VehicleFrame[] {
    return Array.from({ length: seconds * fps }, (_, i) => ({ t: i / fps, boxes: at(i / fps, i) }));
}

const estimate = (list: VehicleFrame[]) => estimateFollowingDistance(list, VIEW);

describe("estimateFollowingDistance", () => {
    it("measures the distance to a car ahead from its apparent width", () => {
        const segments = estimate(frames(() => [vehicle({ meters: 20 })]));
        expect(segments).toHaveLength(1);
        expect(segments[0]).toHaveLength(12);
        expect(segments[0]![0]).toEqual({ t: 0, meters: 20 });
        expect(segments[0]!.at(-1)).toEqual({ t: 5.5, meters: 20 });
    });

    it("follows a car that comes closer and ignores a single bad box", () => {
        const segments = estimate(frames((t, i) => [vehicle({ meters: i === 5 ? 16 : 20 - t })]));
        expect(segments).toHaveLength(1);
        for (const sample of segments[0]!) expect(sample.meters).toBeCloseTo(20 - sample.t, 0);
    });

    it("measures the nearest car in the lane and passes over cars in other lanes", () => {
        const segments = estimate(
            frames(() => [vehicle({ meters: 6, offsetM: 3.5 }), vehicle({ meters: 12 }), vehicle({ meters: 30 })]),
        );
        expect(segments[0]![0]!.meters).toBeCloseTo(12, 1);
    });

    it("treats a tall truck as a heavy vehicle and a low one as a car", () => {
        const heavy = estimate(frames(() => [vehicle({ kind: "truck", widthM: HEAVY_WIDTH_M, shape: 1.3 })]));
        expect(heavy[0]![0]!.meters).toBeCloseTo(15, 1);
        const low = estimate(frames((_, i) => [vehicle({ kind: i % 2 ? "truck" : "car" })]));
        expect(low[0]![0]!.meters).toBeCloseTo(15, 1);
    });

    it("bridges one missed detection and splits at a longer gap", () => {
        expect(estimate(frames((_, i) => (i === 5 ? [] : [vehicle()])))).toHaveLength(1);
        const split = estimate(frames((t) => (t >= 4 && t < 6 ? [] : [vehicle()]), 10));
        expect(split.map((segment) => [segment[0]!.t, segment.at(-1)!.t])).toEqual([
            [0, 3.5],
            [6, 9.5],
        ]);
    });

    it("works at the lower sampling rate of long recordings", () => {
        expect(estimate(frames(() => [vehicle()], 10, 1))[0]).toHaveLength(10);
    });

    it("ignores the bonnet taken for a vehicle", () => {
        const bonnet = vehicle({ x: 500, y: 900, w: 900, h: 170 });
        expect(estimate(frames(() => [bonnet, vehicle()]))[0]![0]!.meters).toBeCloseTo(15, 1);
    });

    const unreliable: [string, VehicleFrame[]][] = [
        ["an empty road", frames(() => [])],
        ["a car in the next lane", frames(() => [vehicle({ offsetM: -3 })])],
        ["a car too far away", frames(() => [vehicle({ meters: 60 })])],
        ["a faint detection", frames(() => [vehicle({ score: 0.35 })])],
        ["a brief sighting", frames((_, i) => (i < 3 ? [vehicle()] : []))],
        ["jittering boxes", frames((_, i) => [vehicle({ meters: i % 2 ? 12 : 17 })])],
        ["oncoming traffic", frames((t) => [vehicle({ meters: 70 - 30 * t })], 2, 4)],
        ["a car changing lanes", frames((t) => [vehicle({ offsetM: -3 + 2.5 * t })], 3, 4)],
        ["a car seen from the side", frames(() => [vehicle({ shape: 0.53 })])],
        ["a motorcycle", frames(() => [vehicle({ kind: "motorcycle", widthM: 0.8, shape: 1.6 })])],
        ["two cars side by side", frames(() => [vehicle({ offsetM: -1.1 }), vehicle({ offsetM: 1.1, meters: 16 })])],
        ["a car cut off by the view", frames(() => [vehicle({ meters: 1.5, offsetM: 1.2 })])],
        [
            "a car partly hidden by another",
            frames(() => [vehicle({ meters: 15, offsetM: 1.2 }), vehicle({ meters: 6, offsetM: 1.6, y: 650 })]),
        ],
    ];
    for (const [name, list] of unreliable) {
        it(`gives no estimate for ${name}`, () => {
            expect(estimate(list)).toEqual([]);
        });
    }

    it("does not report the car behind an unmeasurable vehicle", () => {
        const list = frames(() => [vehicle({ kind: "motorcycle", widthM: 0.8, shape: 1.6, meters: 8 }), vehicle()]);
        expect(estimate(list)).toEqual([]);
    });

    it("gives no estimate for an unusual frame shape", () => {
        const view = { width: 1920, height: 1440, region: { x: 0, y: 0, w: 1920, h: 1440 } };
        expect(
            estimateFollowingDistance(
                frames(() => [vehicle()]),
                view,
            ),
        ).toEqual([]);
    });
});

describe("readSegments", () => {
    it("drops malformed stored samples", () => {
        expect(readSegments(null)).toEqual([]);
        expect(
            readSegments([
                "x",
                [null, { t: 1 }],
                [
                    { t: 0, meters: 5 },
                    { t: 1, meters: -2 },
                ],
            ]),
        ).toEqual([[{ t: 0, meters: 5 }]]);
    });
});
