import { describe, expect, it } from "vitest";
import { automaticRow } from "../plates/rows.js";
import type { AutomaticPlateReading } from "../plates/types.js";
import {
    CAMERA_TO_BUMPER_M,
    CAR_WIDTH_M,
    FOCAL_PER_WIDTH,
    HEAVY_WIDTH_M,
    PLATE_WIDTH_M,
    REAR_CAMERA_TO_BUMPER_M,
    REAR_PLATE_MIN_CHARACTERS,
} from "./calibration.js";
import {
    analyzeVehicles,
    estimateFollowingDistance,
    type VehicleBox,
    type VehicleFrame,
    type VehicleView,
} from "./estimate.js";
import { platePaths } from "./plate-scale.js";
import { readSegments, readVehicles } from "./segments.js";

const VIEW: VehicleView = { width: 1920, height: 1080, region: { x: 0, y: 312, w: 1920, h: 768 } };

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
        const y = Math.round((800 / 1080) * 10_000) / 10_000;
        expect(segments[0]![0]).toEqual({ t: 0, meters: 20, x: 0.5, y });
        expect(segments[0]!.at(-1)).toEqual({ t: 5.5, meters: 20, x: 0.5, y });
    });

    it("locates the lower middle of the measured vehicle", () => {
        const car = vehicle({ offsetM: 1 });
        const sample = estimate(frames(() => [vehicle({ meters: 6, offsetM: -3.5 }), car]))[0]![0]!;
        expect(sample.x).toBeCloseTo((car.x + car.w / 2) / VIEW.width, 3);
        expect(sample.y).toBeCloseTo(800 / VIEW.height, 3);
    });

    it("is not affected by vehicles at the sides of the frame", () => {
        const sides = [vehicle({ x: 0, y: 500, w: 300, h: 400 }), vehicle({ x: 1600, y: 600, w: 320, h: 250 })];
        expect(estimate(frames(() => [...sides, vehicle()]))).toEqual(estimate(frames(() => [vehicle()])));
        expect(estimate(frames(() => sides))).toEqual([]);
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

/** A plate on `box` whose size says the vehicle is `widthM` wide. */
function plateOn(
    box: VehicleBox,
    widthM: number,
    patch: Partial<AutomaticPlateReading> = {},
    seconds = 6,
): AutomaticPlateReading {
    const w = (box.w * PLATE_WIDTH_M) / widthM;
    const at = { x: box.x + (box.w - w) / 2, y: box.y + box.h * 0.6, w, h: w / 3 };
    return {
        number: "B AB 1234",
        country: "DE",
        city: null,
        confidence: 0.95,
        startSec: 0,
        endSec: seconds,
        boxX: at.x,
        boxY: at.y,
        boxW: at.w,
        boxH: at.h,
        trackId: "t1",
        boxHistory: Array.from({ length: seconds * 2 + 1 }, (_, i) => ({ t: i / 2, ...at })),
        ...patch,
    };
}

const row = (reading: AutomaticPlateReading) => automaticRow("u", "a", reading, "2026-01-01T00:00:00Z");

function withPlate(box: VehicleBox, ...readings: AutomaticPlateReading[]): number | undefined {
    const segments = estimateFollowingDistance(
        frames(() => [box]),
        VIEW,
        platePaths(readings.map(row), 1),
    );
    return segments[0]?.[0]?.meters;
}

describe("fusion with the license plate", () => {
    // Close enough for a usable plate in a 1920 px frame.
    const car = vehicle({ meters: 5 });

    it("blends the class width with the width the plate implies", () => {
        const expected = ((5 + CAMERA_TO_BUMPER_M) * (CAR_WIDTH_M + 2)) / 2 / CAR_WIDTH_M - CAMERA_TO_BUMPER_M;
        expect(withPlate(car, plateOn(car, 2))).toBeCloseTo(expected, 1);
        expect(withPlate(car, plateOn(car, 2, {}, 2.5)), "a plate seen for part of the way").toBeCloseTo(expected, 1);
    });

    it("sizes a tall vehicle without a class width from its plate alone", () => {
        const van = vehicle({ meters: 5, widthM: 2, shape: 1.2 });
        expect(withPlate(van)).toBeUndefined();
        expect(withPlate(van, plateOn(van, 2))).toBeCloseTo(5, 1);
        expect(withPlate(van, plateOn(van, 4)), "an implausible width").toBeUndefined();
    });

    it("keeps the class width when the plate cannot be trusted", () => {
        const square = plateOn(car, 2);
        const cases: [string, AutomaticPlateReading][] = [
            ["short registration", plateOn(car, 2, { number: "B A 12" })],
            ["uncertain reading", plateOn(car, 2, { confidence: 0.6 })],
            ["other plate size", plateOn(car, 2, { country: "US" })],
            ["unknown country", plateOn(car, 2, { country: null })],
            ["no path", plateOn(car, 2, { boxHistory: [] })],
            ["too few matches", plateOn(car, 2, {}, 1)],
            ["implausible width", plateOn(car, 2.6)],
            ["another vehicle", plateOn(vehicle({ meters: 5, offsetM: 4 }), 2)],
            ["two lines", { ...square, boxHistory: square.boxHistory!.map((s) => ({ ...s, h: s.w / 1.5 })) }],
            [
                "unsteady width",
                {
                    ...square,
                    boxHistory: square.boxHistory!.map((s, i) => ({ ...s, w: s.w * (i % 2 ? 0.9 : 1.25) })),
                },
            ],
        ];
        for (const [name, reading] of cases) expect(withPlate(car, reading), name).toBeCloseTo(5, 1);
    });

    it("still gives no estimate for a side view or a motorcycle", () => {
        const side = vehicle({ meters: 5, shape: 0.53 });
        expect(withPlate(side, plateOn(side, 1.8))).toBeUndefined();
        const bike = vehicle({ meters: 5, kind: "motorcycle", shape: 1.5 });
        expect(withPlate(bike, plateOn(bike, 1.8))).toBeUndefined();
    });

    it("maps plate boxes from the original's pixels", () => {
        const [path] = platePaths([row(plateOn(car, 2))], 0.5);
        expect(path!.samples[0]!.w).toBeCloseTo(((car.w * PLATE_WIDTH_M) / 2) * 0.5);
    });
});

describe("vehicle paths", () => {
    it("keeps every recognized vehicle in shares of the frame", () => {
        const ahead = vehicle();
        const beside = vehicle({ offsetM: 3.5 });
        const { vehicles } = analyzeVehicles(
            frames((_, i) => [
                ahead,
                beside,
                vehicle({ offsetM: -3.5, score: 0.35 }),
                ...(i === 3 ? [vehicle({ offsetM: 6, score: 0.5 })] : []),
            ]),
            VIEW,
        );
        expect(vehicles).toHaveLength(2);
        expect(vehicles[0]!.kind).toBe("car");
        const [t, x, y, w, h] = vehicles[0]!.samples[1]!;
        expect(t).toBe(0.5);
        expect(x).toBeCloseTo(ahead.x / VIEW.width, 3);
        expect(y).toBeCloseTo(ahead.y / VIEW.height, 3);
        expect(w).toBeCloseTo(ahead.w / VIEW.width, 3);
        expect(h).toBeCloseTo(ahead.h / VIEW.height, 3);
    });

    it("outlines vehicles across the full width, also from the side", () => {
        const left = vehicle({ x: 0, y: 600, w: 200, h: 200, kind: "truck" });
        const right = vehicle({ x: 1500, y: 700, w: 400, h: 160 });
        const bonnet = vehicle({ x: 100, y: 850, w: 1700, h: 230 });
        const { vehicles } = analyzeVehicles(
            frames(() => [left, right, bonnet]),
            VIEW,
        );
        expect(vehicles.map(({ kind }) => kind)).toEqual(["truck", "car"]);
        expect(vehicles[1]!.samples[0]![1]).toBeCloseTo(1500 / 1920, 3);
    });

    it("follows a vehicle passing at the side and keeps a sure single sighting", () => {
        const passing = analyzeVehicles(
            frames((_, i) => [vehicle({ x: 1200 + i * 250, y: 600, w: 200 + i * 100, h: 150 + i * 60 })], 1),
            VIEW,
        );
        expect(passing.vehicles.map(({ samples }) => samples.length)).toEqual([2]);
        const apart = analyzeVehicles(
            frames((_, i) => [vehicle({ x: i ? 1100 : 1350, y: 600, w: i ? 300 : 550, h: i ? 200 : 320 })], 1),
            VIEW,
        );
        expect(apart.vehicles, "two different vehicles").toHaveLength(2);
        const once = analyzeVehicles(
            frames((_, i) => (i === 2 ? [vehicle({ x: 0, y: 600, w: 300, h: 250 })] : [])),
            VIEW,
        );
        expect(once.vehicles).toHaveLength(1);
    });

    it("drops malformed stored samples", () => {
        expect(readVehicles(null)).toEqual([]);
        expect(
            readVehicles([
                "x",
                [[0, 0.1, 0.2, 0.3, 0.4]],
                { kind: "car", samples: [[0, 1]] },
                { kind: "boat", samples: [[0, 0.1, 0.2, 0.3, 0.4]] },
                {
                    kind: "bus",
                    samples: [
                        [0, 0.1, 0.2, 0.3, 0.4],
                        [1, "a", 0, 0, 0],
                    ],
                },
            ]),
        ).toEqual([{ kind: "bus", samples: [[0, 0.1, 0.2, 0.3, 0.4]] }]);
    });
});

describe("readSegments", () => {
    it("drops malformed stored samples", () => {
        expect(readSegments(null)).toEqual([]);
        expect(
            readSegments([
                "x",
                [null, { t: 1 }, { t: 1, meters: 5 }],
                [
                    { t: 0, meters: 5, x: 0.5, y: 0.7 },
                    { t: 1, meters: -2, x: 0.5, y: 0.7 },
                ],
            ]),
        ).toEqual([[{ t: 0, meters: 5, x: 0.5, y: 0.7 }]]);
    });
});

function rearVehicle({
    meters = 15,
    offsetM = 0,
    widthM = CAR_WIDTH_M,
    shape = 0.8,
    ...rest
}: Placement = {}): VehicleBox {
    const w = (FOCAL_PER_WIDTH * VIEW.width * widthM) / (meters + REAR_CAMERA_TO_BUMPER_M);
    const h = w * shape;
    const cx = VIEW.width / 2 + (offsetM / widthM) * w;
    return { x: cx - w / 2, y: 800 - h, w, h, kind: "car", score: 0.7, ...rest };
}

describe("rear following distance", () => {
    it("subtracts the shorter rear camera offset", () => {
        const segments = estimateFollowingDistance(
            frames(() => [rearVehicle({ meters: 12 })]),
            VIEW,
            [],
            "rear",
        );
        expect(segments[0]![0]!.meters).toBeCloseTo(12, 1);
    });

    it("measures a close centered vehicle that fills more than half the frame", () => {
        const close = rearVehicle({ meters: 1.2 });
        expect(close.w / VIEW.width).toBeGreaterThan(0.5);
        const segments = estimateFollowingDistance(
            frames(() => [close]),
            VIEW,
            [],
            "rear",
        );
        expect(segments[0]![0]!.meters).toBeCloseTo(1.2, 1);
        expect(
            estimateFollowingDistance(
                frames(() => [close]),
                VIEW,
            ),
        ).toEqual([]);
    });

    it("keeps a vehicle whose lower edge is partly cut by the rear hatch", () => {
        const hatch = rearVehicle({ meters: 8, shape: 0.52 });
        expect(
            estimateFollowingDistance(
                frames(() => [hatch]),
                VIEW,
                [],
                "rear",
            )[0]![0]!.meters,
        ).toBeCloseTo(8, 1);
        expect(estimate(frames(() => [vehicle({ meters: 8, shape: 0.52 })]))).toEqual([]);
    });

    it("leaves Italian front plates out of the rear plate list", () => {
        expect(REAR_PLATE_MIN_CHARACTERS.IT).toBeUndefined();
        expect(REAR_PLATE_MIN_CHARACTERS.DE).toBe(7);
        const car = rearVehicle({ meters: 5 });
        const italian = plateOn(car, 2, { country: "IT", number: "AB 123 CD" });
        expect(platePaths([row(italian)], 1, REAR_PLATE_MIN_CHARACTERS)).toEqual([]);
        expect(platePaths([row(italian)], 1)).toHaveLength(1);
    });

    it("follows a vehicle that falls behind and drifts toward the middle", () => {
        const receding = analyzeVehicles(
            frames((_, i) => [rearVehicle({ x: 200 + i * 80, y: 620, w: 360 - i * 40, h: 260 - i * 30 })], 1),
            VIEW,
            [],
            "rear",
        );
        expect(receding.vehicles.map(({ samples }) => samples.length)).toEqual([2]);
        expect(receding.facing).toBe("rear");
    });
});
