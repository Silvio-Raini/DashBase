import { describe, expect, it } from "vitest";
import type { BlurRegion } from "../blur-regions.js";
import { cloudBlurBoxes } from "./cloud-blur.js";

function region(overrides: Partial<BlurRegion>): BlurRegion {
    return {
        id: "r1",
        channel: "front",
        style: "pixelate",
        startSec: 2,
        endSec: 6,
        autoEnd: false,
        lastTrackLost: false,
        keyframes: [{ contentSec: 2, rect: { xPct: 0.1, yPct: 0.2, wPct: 0.2, hPct: 0.1 }, pinned: true }],
        ...overrides,
    };
}

describe("cloudBlurBoxes", () => {
    it("merges a still zone into one box clipped to the export range", () => {
        const boxes = cloudBlurBoxes([region({})], "front", 3, 10);
        expect(boxes).toHaveLength(1);
        expect(boxes[0]).toMatchObject({ startSec: 3, endSec: 6, style: "pixelate" });
        expect(boxes[0]!.x).toBeCloseTo(0.1);
        expect(boxes[0]!.y).toBeCloseTo(0.2);
        expect(boxes[0]!.w).toBeCloseTo(0.2);
        expect(boxes[0]!.h).toBeCloseTo(0.1);
    });

    it("ignores zones of another camera", () => {
        expect(cloudBlurBoxes([region({ channel: "rear" })], "front", 0, 10)).toEqual([]);
    });

    it("covers the whole travel of a moving zone", () => {
        const boxes = cloudBlurBoxes(
            [
                region({
                    startSec: 0,
                    endSec: 1,
                    keyframes: [
                        { contentSec: 0, rect: { xPct: 0, yPct: 0, wPct: 0.1, hPct: 0.1 }, pinned: true },
                        { contentSec: 1, rect: { xPct: 0.5, yPct: 0, wPct: 0.1, hPct: 0.1 }, pinned: true },
                    ],
                }),
            ],
            "front",
            0,
            1,
        );
        expect(boxes.length).toBeGreaterThan(1);
        expect(Math.min(...boxes.map((box) => box.x))).toBe(0);
        expect(Math.max(...boxes.map((box) => box.x + box.w))).toBeCloseTo(0.6);
        expect(boxes[0]!.startSec).toBe(0);
        expect(boxes[boxes.length - 1]!.endSec).toBe(1);
    });
});
