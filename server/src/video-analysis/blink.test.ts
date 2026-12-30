import { describe, expect, it } from "vitest";
import { findBlinks, GRID_H, GRID_W } from "./blink.js";

type Rgb = [number, number, number];
const AMBER: Rgb = [250, 170, 40];
const FPS = 10;

interface Lamp {
    /** Column and row of the lamp's upper left cell. */
    x: number;
    y: number;
    isLit: (t: number) => boolean;
    color?: Rgb;
    size?: [number, number];
}

const blinking =
    (hz: number, from = 0, to = 100, phase = 0) =>
    (t: number) =>
        t >= from && t < to && (t * hz + phase) % 1 < 0.5;

/** The rear of a car with a window, a bumper and two dim tail lights. */
function crops(seconds: number, lamps: readonly Lamp[]): Uint8Array[] {
    return Array.from({ length: Math.round(seconds * FPS) }, (_, i) => {
        const crop = new Uint8Array(GRID_W * GRID_H * 3);
        const put = (x: number, y: number, rgb: Rgb) => crop.set(rgb, (y * GRID_W + x) * 3);
        for (let y = 0; y < GRID_H; y += 1) {
            for (let x = 0; x < GRID_W; x += 1) {
                const isWindow = y > 2 && y < 8 && x > 5 && x < 26;
                const v = isWindow ? 40 : 90 + ((x * 7 + y * 13) % 30) + (y > 17 ? -30 : 0);
                put(x, y, [v, v, v + 8]);
            }
        }
        for (const lamp of lamps) {
            const [w, h] = lamp.size ?? [3, 2];
            const rgb: Rgb = lamp.isLit(i / FPS) ? (lamp.color ?? AMBER) : [110, 50, 40];
            for (let y = lamp.y; y < lamp.y + h; y += 1) for (let x = lamp.x; x < lamp.x + w; x += 1) put(x, y, rgb);
        }
        return crop;
    });
}

describe("findBlinks", () => {
    it.each([1, 1.5, 2])("finds a left turn signal at %s Hz", (hz) => {
        const found = findBlinks(crops(8, [{ x: 3, y: 12, isLit: blinking(hz, 2, 6) }]), 10, FPS);
        expect(found).toHaveLength(1);
        const [episode] = found;
        expect(episode!.direction).toBe("left");
        expect(episode!.start).toBeGreaterThan(11.5);
        expect(episode!.start).toBeLessThan(12.8);
        expect(episode!.end).toBeGreaterThan(15);
        expect(episode!.end).toBeLessThan(16.5);
        expect(episode!.confidence).toBeGreaterThan(0.7);
        const lamp = episode!.lamps[0]!;
        expect(lamp.x + lamp.w / 2).toBeCloseTo(4.5 / GRID_W, 1);
        expect(lamp.y + lamp.h / 2).toBeCloseTo(13 / GRID_H, 1);
    });

    it("finds a right turn signal", () => {
        const found = findBlinks(crops(5, [{ x: 26, y: 12, isLit: blinking(1.4) }]), 0, FPS);
        expect(found.map((e) => e.direction)).toEqual(["right"]);
    });

    it("reads lamps flashing together as hazard lights", () => {
        const isLit = blinking(1.4);
        const found = findBlinks(
            crops(5, [
                { x: 3, y: 12, isLit },
                { x: 26, y: 12, isLit },
            ]),
            0,
            FPS,
        );
        expect(found.map((e) => e.direction)).toEqual(["hazard"]);
        expect(found[0]!.lamps).toHaveLength(2);
        expect(found[0]!.lamps[0]!.x).toBeLessThan(found[0]!.lamps[1]!.x);
    });

    it("finds nothing on a vehicle without blinking lamps", () => {
        expect(findBlinks(crops(6, [{ x: 3, y: 12, isLit: () => false }]), 0, FPS)).toEqual([]);
    });

    it("ignores brake lights that switch on once or at an uneven pace", () => {
        const red: Rgb = [255, 60, 50];
        const once = (t: number) => t > 2;
        const uneven = (t: number) => (t > 1 && t < 1.3) || (t > 2.9 && t < 4.4) || (t > 4.7 && t < 4.9);
        for (const isLit of [once, uneven]) {
            expect(findBlinks(crops(6, [{ x: 3, y: 12, isLit, color: red }]), 0, FPS)).toEqual([]);
        }
    });

    it("ignores white flicker and lamps flashing in turn", () => {
        const white: Rgb = [250, 250, 250];
        expect(findBlinks(crops(5, [{ x: 3, y: 12, isLit: blinking(1.5), color: white }]), 0, FPS)).toEqual([]);
        const alternating = crops(5, [
            { x: 3, y: 12, isLit: blinking(1.5) },
            { x: 26, y: 12, isLit: blinking(1.5, 0, 100, 0.5) },
        ]);
        expect(findBlinks(alternating, 0, FPS)).toEqual([]);
    });

    it("ignores a flicker much faster than turn signals", () => {
        expect(findBlinks(crops(5, [{ x: 3, y: 12, isLit: blinking(3.3) }]), 0, FPS)).toEqual([]);
    });

    it("needs more than two flashes", () => {
        expect(findBlinks(crops(6, [{ x: 3, y: 12, isLit: blinking(1.5, 2, 3.2) }]), 0, FPS)).toEqual([]);
    });
});
