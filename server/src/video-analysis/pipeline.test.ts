import { describe, expect, it } from "vitest";
import { type Detection, decodeRoadUsers, decodeSigns, ROAD_CLASSES, type RoadClass, sortScene } from "./detect.js";
import { hasMoved, thumbnail } from "./ego-motion.js";
import type { RgbImage } from "./image.js";
import { motionOf, UNDIRECTED_LANE } from "./lane-tracks.js";
import { readRoadScene, type RoadMasks } from "./lanes.js";
import type { Perception } from "./perception.js";
import { analysisSampleRate, analyzeFrames, smoothStates, workingSize } from "./pipeline.js";
import { filledSightings, Tracker } from "./track.js";
import { checkAnalysis } from "./validate.js";

const W = 640;
const H = 360;
const HORIZON = 0.5;

const det = <K extends string>(kind: K, x: number, y: number, w: number, h: number, score = 0.8): Detection<K> => ({
    kind,
    x,
    y,
    w,
    h,
    score,
});

/** A road whose lines run from the vanishing point toward `feet` at the lower edge. */
function road(feet: number[], dashed: number[] = []): { image: RgbImage; masks: RoadMasks } {
    const data = new Uint8Array(W * H * 3).fill(90);
    const line = new Float32Array(W * H);
    const drivable = new Float32Array(W * H);
    for (let y = Math.ceil((HORIZON + 0.05) * H); y < H; y += 1) {
        const below = y / H - HORIZON;
        const depth = 1 / below;
        const half = Math.max(1, Math.round(below * H * 0.05));
        drivable.fill(0.9, y * W, (y + 1) * W);
        feet.forEach((foot, i) => {
            const x = Math.round((0.5 + ((foot - 0.5) * below) / 0.5) * W);
            const isPaint = !dashed.includes(i) || Math.floor(depth / 1.5) % 2 === 0;
            for (let c = Math.max(0, x - half); c <= Math.min(W - 1, x + half); c += 1) {
                line[y * W + c] = 0.9;
                if (isPaint) data.fill(230, (y * W + c) * 3, (y * W + c) * 3 + 3);
            }
        });
    }
    return { image: { data, width: W, height: H }, masks: { width: W, height: H, line, drivable } };
}

const emptyMasks = (): RoadMasks => ({
    width: 64,
    height: 36,
    line: new Float32Array(64 * 36),
    drivable: new Float32Array(64 * 36),
});
const gray: RgbImage = { data: new Uint8Array(W * H * 3).fill(100), width: W, height: H };

function fake(count: number, at: (i: number) => Detection<RoadClass>[], extra: Partial<Perception> = {}) {
    let i = -1;
    const see: Perception = {
        roadUsers: async () => at(++i),
        signs: async () => [],
        road: async () => emptyMasks(),
        lightState: async () => "unknown",
        ...extra,
    };
    return analyzeFrames(
        Array.from({ length: count }, () => gray),
        { width: W * 2, height: H * 2, facing: "front" },
        2,
        see,
    );
}

describe("detections", () => {
    it("decodes model rows and merges overlapping vehicles", () => {
        const row = (box: number[], kind: RoadClass, score: number) => [
            ...box,
            ...ROAD_CLASSES.map((k) => (k === kind ? score : 0)),
        ];
        const rows = [
            ...row([0, 0, 320, 192], "car", 0.8),
            ...row([2, 0, 320, 190], "truck", 0.6),
            ...row([400, 100, 440, 200], "person", 0.25),
            ...row([500, 100, 540, 200], "car", 0.25),
        ];
        const found = decodeRoadUsers(rows, 1280, 768);
        expect(found.map((d) => d.kind)).toEqual(["car", "person"]);
        expect(found[0]).toMatchObject({ x: 0, y: 0, w: 640, h: 384 });
    });

    it("decodes signs and lights", () => {
        const found = decodeSigns([0.9, 0.1, 0.1, 0.8, 0.1, 0.1], [0.5, 0.5, 0.1, 0.2, 0.2, 0.2, 0.1, 0.1, 0, 0, 1, 1], 1000, 500);
        expect(found.map((d) => d.kind)).toEqual(["sign", "light"]);
        expect(found[0]!.x).toBeCloseTo(450);
        expect(found[0]!.h).toBeCloseTo(100);
    });

    it("pairs riders with their two-wheelers", () => {
        const scene = sortScene(
            [
                det("person", 110, 100, 30, 70),
                det("bicycle", 100, 140, 50, 50),
                det("bicycle", 300, 140, 50, 50),
                det("person", 450, 100, 30, 90),
                det("person", 560, 100, 30, 70),
                det("motorcycle", 550, 140, 50, 50),
                det("car", 200, 220, 100, 80),
                det("person", 230, 230, 20, 25),
            ],
            W,
            H,
        );
        expect(scene.map((d) => d.kind).sort()).toEqual(["car", "cyclist", "motorcycle", "person"]);
        expect(scene.find((d) => d.kind === "cyclist")).toMatchObject({ x: 100, y: 100, w: 50, h: 90 });
    });
});

describe("tracking", () => {
    it("follows moving boxes and fills gaps", () => {
        const tracker = new Tracker({ maxShift: 1, minReach: 10, maxGrowth: 2, maxMissed: 1 });
        const a = tracker.add(0, [det("car", 0, 0, 50, 50), det("car", 300, 0, 50, 50)]);
        const b = tracker.add(1, [det("car", 290, 0, 50, 50), det("car", 10, 0, 50, 50)]);
        expect(b).toEqual([a[1], a[0]]);
        const c = tracker.add(3, [det("car", 30, 0, 50, 50)]);
        expect(c[0]).toBe(a[0]);
        expect(filledSightings(a[0]!).map((s) => s.box.x)).toEqual([0, 10, 20, 30]);
    });
});

describe("lanes", () => {
    it("finds lines, the horizon and the pattern of the paint", () => {
        const { image, masks } = road([0.2, 0.8], [0]);
        const scene = readRoadScene(masks, image);
        expect(scene.lines).toHaveLength(2);
        expect(scene.horizon).toBeCloseTo(HORIZON, 1);
        const [left, right] = [...scene.lines].sort((p, q) => p.b - q.b);
        expect(left!.style).toBe("dashed");
        expect(right!.style).toBe("solid");
    });

    it("tells oncoming from following traffic", () => {
        const path = (n: number, grow: number) =>
            Array.from({ length: n }, (_, index) => {
                const w = 0.03 * grow ** index;
                return { index, x: 0.3, bottom: 0.7, w, h: w };
            });
        expect(motionOf(path(4, 1.7), 0.5, "front", () => true)).toBe("opposite");
        expect(motionOf(path(4, 1.7), 0.5, "rear", () => true)).toBeNull();
        expect(motionOf(path(10, 1), 0.5, "front", () => true)).toBe("same");
        expect(motionOf(path(10, 1), 0.5, "front", () => false)).toBeNull();
    });

    it("gives neighboring lanes a direction only from observed traffic", async () => {
        const { image, masks } = road([0.3, 0.7, -0.1]);
        const run = (withCar: boolean) => {
            let i = -1;
            return analyzeFrames(
                Array.from({ length: 8 }, () => image),
                { width: W, height: H, facing: "front" },
                2,
                {
                    roadUsers: async () => {
                        i += 1;
                        if (!withCar || i > 4) return [];
                        // An oncoming car in the left lane, growing as it nears.
                        const below = 0.06 * 1.6 ** i;
                        const w = below * 0.6 * W;
                        const cx = (0.5 - 0.4 * (below / 0.5)) * W;
                        return [det("car", cx - w / 2, (HORIZON + below) * H - w * 0.8, w, w * 0.8)];
                    },
                    signs: async () => [],
                    road: async () => masks,
                    lightState: async () => "unknown",
                },
            );
        };
        const alone = (await run(false)).frames[2]!;
        expect(alone.lanes.map((l) => l.direction)).toEqual(["same", "same"]);
        expect(alone.roadMarkings?.map((m) => m.kind)).toEqual([UNDIRECTED_LANE]);
        const busy = (await run(true)).frames[2]!;
        expect(busy.lanes.map((l) => l.direction).sort()).toEqual(["opposite", "same", "same"]);
        expect(busy.roadMarkings).toBeUndefined();
    });

    it("notices whether the camera moves", () => {
        const noise = (seed: number): RgbImage => ({
            data: Uint8Array.from({ length: W * H * 3 }, (_, i) => (Math.floor((i / 3) % W / 40) + seed) % 2 ? 200 : 40),
            width: W,
            height: H,
        });
        expect(hasMoved(thumbnail(noise(0)), thumbnail(noise(0)), [])).toBe(false);
        expect(hasMoved(thumbnail(noise(0)), thumbnail(noise(1)), [])).toBe(true);
    });
});

describe("pipeline", () => {
    it("assembles valid frames in the original's pixels with stable ids", async () => {
        let s = 0;
        const result = await fake(
            6,
            (i) => [
                det("truck", 200 + i * 5, 150, 100, 80),
                det("person", 50, 150, 30, 90),
                det("person", 510, 150, 30, 70),
                det("bicycle", 500, 190, 50, 50),
                det("stop", 400, 50, 30, 30),
                ...(i === 2 ? [det("car", 300, 280, 40, 30, 0.35)] : []),
            ],
            {
                signs: async () => [det("sign", 400, 50, 30, 30), det("light", 100 + s++, 20, 15, 40)],
                lightState: async () => "green",
                vehicleType: { minSize: 50, cut: () => new Uint8Array(1), judge: async () => "van" },
            },
        );
        expect(checkAnalysis({ ...result, fps: 30 }, "a").isValid).toBe(true);
        expect(result.frames.map((f) => f.t)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
        const frame = result.frames[2]!;
        expect(frame.vehicles).toEqual([{ id: "v1", type: "van", box: [420, 300, 200, 160], confidence: 0.8 }]);
        expect(frame.pedestrians.map((p) => p.id)).toEqual(["p1"]);
        expect(frame.cyclists.map((c) => c.id)).toEqual(["c1"]);
        expect(frame.trafficSigns).toMatchObject([{ id: "s1", label: "stop" }]);
        expect(frame.trafficLights).toMatchObject([{ id: "tl1", state: "green" }]);
        expect(result.frames.every((f) => f.vehicles[0]?.id === "v1")).toBe(true);
    });

    it("leaves unknown signs unlabeled and drops signs on vehicles", async () => {
        const result = await fake(4, () => [det("car", 200, 150, 100, 80)], {
            signs: async () => [det("sign", 400, 50, 30, 30), det("sign", 240, 190, 15, 15)],
        });
        expect(result.frames[0]!.trafficSigns).toHaveLength(1);
        expect(result.frames[0]!.trafficSigns[0]).not.toHaveProperty("label");
    });

    it("evens out single odd light readings", () => {
        expect(smoothStates(["red", "unknown", "red", "red", "green", "unknown"])).toEqual([
            "red",
            "red",
            "red",
            "red",
            "unknown",
            "unknown",
        ]);
    });

    it("bounds the work for long and large recordings", () => {
        expect(analysisSampleRate(60)).toBe(2);
        expect(analysisSampleRate(7200)).toBe(1);
        expect(workingSize(3840, 2160)).toEqual({ width: 1280, height: 720 });
        expect(workingSize(640, 360)).toEqual({ width: 640, height: 360 });
    });
});
