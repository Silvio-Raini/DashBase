import { describe, expect, it } from "vitest";
import type { Detection } from "./detect.js";
import { addZoomed, viewOf, zoomRegion } from "./detail.js";
import type { Rect, RgbImage } from "./image.js";
import { analyzeFrames } from "./pipeline.js";

const frame = (width: number, height: number): RgbImage => ({
    width,
    height,
    data: new Uint8Array(width * height * 3).fill(80),
});
const WORK = { width: 1280, height: 720 };
const ORIGINAL = frame(2560, 1440);
const det = <K extends string>(kind: K, x: number, y: number, w: number, h: number, score = 0.8): Detection<K> => ({
    kind,
    x,
    y,
    w,
    h,
    score,
});

describe("detail of the original", () => {
    it("keeps the original beside a smaller working frame", () => {
        const view = viewOf(ORIGINAL, WORK);
        expect(view.image).toMatchObject(WORK);
        expect(view.detail).toBe(ORIGINAL);
        expect(view.inDetail({ x: 10, y: 20, w: 30, h: 40 })).toEqual({ x: 20, y: 40, w: 60, h: 80 });
        const small = frame(1280, 720);
        expect(viewOf(small, WORK).detail).toBe(small);
        expect(zoomRegion(viewOf(small, WORK), 0.5)).toBeNull();
    });

    it("adds distant objects from a closer look without doubling them", () => {
        const view = viewOf(ORIGINAL, WORK);
        const region = zoomRegion(view, 0.55)!;
        expect(region).toEqual({ x: 640, y: 288, w: 1280, h: 720 });
        expect(zoomRegion(view, 0.1)!.y).toBe(0);
        const merged = addZoomed(
            [det("sign", 500, 300, 20, 20, 0.6)],
            [
                det("light", 1002, 602, 36, 36, 0.7),
                det("sign", 1400, 600, 16, 16),
                det("sign", 640, 600, 30, 30),
                det("sign", 800, 400, 500, 300),
            ],
            region,
            view,
        );
        expect(merged).toEqual([det("sign", 501, 301, 18, 18, 0.7), det("sign", 700, 300, 8, 8)]);
    });

    it("reads light states, distant signs and vehicle types from the original", async () => {
        const looks: { width: number; region?: Rect }[] = [];
        const lights: { width: number; box: Rect }[] = [];
        const cuts: { width: number; box: Rect }[] = [];
        const result = await analyzeFrames([ORIGINAL, ORIGINAL, ORIGINAL], { ...ORIGINAL, facing: "front" }, 2, {
            roadUsers: async (image) => {
                expect(image).toMatchObject(WORK);
                return [det("car", 100, 400, 100, 80)];
            },
            signs: async (image, region) => {
                looks.push({ width: image.width, region });
                return region ? [det("sign", 1400, 600, 16, 16)] : [det("light", 200, 100, 10, 20)];
            },
            road: async () => ({
                width: 64,
                height: 36,
                line: new Float32Array(2304),
                drivable: new Float32Array(2304),
            }),
            lightState: async (image, box) => {
                lights.push({ width: image.width, box });
                return "red";
            },
            vehicleType: {
                minSize: 48,
                cut: (image, box) => {
                    cuts.push({ width: image.width, box });
                    return new Uint8Array(1);
                },
                judge: async () => "car",
            },
        });
        expect(looks.slice(0, 2).map((look) => [look.width, look.region !== undefined])).toEqual([
            [1280, false],
            [2560, true],
        ]);
        expect(lights[0]).toMatchObject({ width: 2560, box: { x: 400, y: 200, w: 20, h: 40 } });
        expect(cuts[0]).toMatchObject({ width: 2560, box: { x: 200, y: 800, w: 200, h: 160 } });
        expect(result.frames[0]!.trafficSigns[0]!.box).toEqual([1400, 600, 16, 16]);
        expect(result.frames[0]!.trafficLights[0]).toMatchObject({ box: [400, 200, 20, 40], state: "red" });
    });
});
