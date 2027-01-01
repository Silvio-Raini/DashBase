import { describe, expect, it } from "vitest";
import { findConstructionLines } from "./construction-lines.js";
import { findCrossLines } from "./cross-lines.js";
import type { RgbImage } from "./image.js";
import type { RoadMasks } from "./lanes.js";

const W = 640;
const H = 360;

function scene(): { image: RgbImage; masks: RoadMasks } {
    const data = new Uint8Array(W * H * 3);
    for (let i = 0; i < W * H; i += 1) data.fill(70, i * 3, i * 3 + 3);
    const drivable = new Float32Array(W * H);
    for (let y = Math.round(H * 0.45); y < H; y += 1) drivable.fill(0.9, y * W, (y + 1) * W);
    return {
        image: { data, width: W, height: H },
        masks: { width: W, height: H, line: new Float32Array(W * H), drivable },
    };
}

function paint(image: RgbImage, x0: number, x1: number, y: number, thick: number, color = [230, 230, 230]): void {
    for (let y0 = y; y0 < y + thick; y0 += 1) {
        for (let x = x0; x < x1; x += 1) image.data.set(color, (y0 * W + x) * 3);
    }
}

describe("cross lines", () => {
    it("reads a solid bar across the lane as a stop line", () => {
        const { image, masks } = scene();
        paint(image, 180, 460, 240, 4);
        const found = findCrossLines(image, masks, 0.42);
        expect(found.some((line) => line.kind === "stop" && line.y0 >= 238 && line.y0 <= 246)).toBe(true);
    });

    it("reads a row of short bars as a yield line", () => {
        const { image, masks } = scene();
        for (let x = 190; x < 450; x += 28) paint(image, x, x + 12, 250, 4);
        const found = findCrossLines(image, masks, 0.42);
        expect(found.some((line) => line.kind === "yield")).toBe(true);
        expect(found.some((line) => line.kind === "stop")).toBe(false);
    });

    it("keeps a yield line across a gap in the dashes", () => {
        const { image, masks } = scene();
        for (let x = 140; x < 280; x += 28) paint(image, x, x + 12, 250, 4);
        for (let x = 400; x < 540; x += 28) paint(image, x, x + 12, 250, 4);
        const found = findCrossLines(image, masks, 0.42).filter((line) => line.kind === "yield");
        expect(found.length).toBeGreaterThan(0);
        const line = found.reduce((best, next) => (next.x1 - next.x0 > best.x1 - best.x0 ? next : best));
        expect(line.x0).toBeLessThanOrEqual(150);
        expect(line.x1).toBeGreaterThanOrEqual(520);
    });

    it("leaves zebra bars out", () => {
        const { image, masks } = scene();
        for (let x = 160; x < 480; x += 36) paint(image, x, x + 16, 220, 40);
        const found = findCrossLines(image, masks, 0.42);
        expect(found).toEqual([]);
    });

    it("leaves a distant zebra, with short stripes, out", () => {
        const { image, masks } = scene();
        for (let y = 210; y < 270; y += 10) {
            for (let x = 160; x < 480; x += 28) paint(image, x, x + 12, y, 5);
        }
        const found = findCrossLines(image, masks, 0.42);
        expect(found.filter((line) => line.kind === "yield")).toEqual([]);
    });

    it("does not read the ends of zebra bars as a yield line", () => {
        const { image, masks } = scene();
        // The body of each bar is a little darker than its ends, so the ridge sits on a thin edge.
        for (let x = 160; x < 480; x += 36) {
            paint(image, x, x + 16, 220, 40, [200, 200, 200]);
            paint(image, x, x + 16, 220, 2);
            paint(image, x, x + 16, 258, 2);
        }
        const found = findCrossLines(image, masks, 0.42);
        expect(found.filter((line) => line.kind === "yield")).toEqual([]);
    });

    it("reads a yellow line on the road as a construction line", () => {
        const { image, masks } = scene();
        for (let y = 200; y < 340; y += 1) {
            const x = Math.round(300 + (y - 200) * 0.4);
            paint(image, x, x + 4, y, 1, [220, 180, 40]);
        }
        const found = findConstructionLines(image, masks, 0.42);
        expect(found.length).toBeGreaterThan(0);
        expect(found[0]!.points.length).toBeGreaterThan(1);
    });
});
