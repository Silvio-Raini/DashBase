import { describe, expect, it, vi } from "vitest";
import { FOLLOW_FPS, type FollowFrame, followSize, PlateFollower } from "./follow.js";
import type { RawDetection } from "./geometry.js";
import { canBridge, mixBox, shiftOf, simplifyHistory } from "./history.js";
import type { Rect, RgbImage } from "./image.js";
import { PlateTracker } from "./track.js";
import type { PlateBoxSample } from "./types.js";

vi.setConfig({ testTimeout: 20_000 });

const WIDTH = 640;
const HEIGHT = 360;

/** A textured car around each plate on a plain road. */
function scene(t: number, plates: readonly Rect[]): FollowFrame {
    const data = new Uint8Array(WIDTH * HEIGHT).fill(90);
    for (const plate of plates) {
        const left = Math.max(0, Math.floor(plate.x - plate.w * 0.8));
        const right = Math.min(WIDTH, Math.ceil(plate.x + plate.w * 1.8));
        const top = Math.max(0, Math.floor(plate.y - plate.h * 2.5));
        const bottom = Math.min(HEIGHT, Math.ceil(plate.y + plate.h * 3.5));
        for (let y = top; y < bottom; y += 1) {
            const v = (y + 0.5 - plate.y) / plate.h;
            for (let x = left; x < right; x += 1) {
                const u = (x + 0.5 - plate.x) / plate.w;
                const isPlate = u >= 0 && u < 1 && v >= 0 && v < 1;
                data[y * WIDTH + x] = isPlate
                    ? Math.floor(u * 9) % 3 === 1
                        ? 30
                        : 235
                    : Math.round(110 + 60 * Math.sin(u * 7 + v * 1.3) + 30 * Math.cos(v * 2.1 - u * 3));
            }
        }
    }
    return { t, data, width: WIDTH, height: HEIGHT };
}

function color(frame: FollowFrame): RgbImage {
    const data = new Uint8Array(frame.data.length * 3);
    for (let i = 0; i < data.length; i += 1) data[i] = frame.data[Math.floor(i / 3)]!;
    return { data, width: frame.width, height: frame.height };
}

/** A plate that speeds up toward the right edge, as when overtaking. */
function passing(t: number): Rect {
    const w = 70 + 40 * t * t;
    const h = w / 3;
    const cx = 200 + 60 * t + 320 * t * t * t;
    return { x: cx - w / 2, y: 200 - h / 2, w, h };
}

function run(seconds: number, platesAt: (t: number) => Rect[], isDetected: (t: number) => boolean = () => true) {
    const tracker = new PlateTracker();
    for (let i = 0; i <= seconds * FOLLOW_FPS; i += 1) {
        const t = i / FOLLOW_FPS;
        const plates = platesAt(t);
        const frame = scene(t, plates);
        tracker.advance(frame);
        if (i % (FOLLOW_FPS / 2) !== 0) continue;
        const boxes: RawDetection[] = isDetected(t) ? plates.map((plate) => ({ ...plate, score: 0.8 })) : [];
        tracker.update(t, color(frame), boxes);
    }
    return tracker.finish();
}

function boxAt(history: readonly PlateBoxSample[], t: number): Rect {
    const index = history.findIndex((sample) => sample.t >= t);
    const next = history[index]!;
    const previous = history[index - 1] ?? next;
    return next.t === previous.t ? next : mixBox(previous, next, (t - previous.t) / (next.t - previous.t));
}

describe("PlateFollower", () => {
    it("shrinks only large frames", () => {
        expect(followSize(3840, 2160)).toEqual({ width: 1280, height: 720 });
        expect(followSize(640, 360)).toEqual({ width: 640, height: 360 });
    });

    it("stays on an accelerating plate and reports when it leaves the frame", () => {
        const follower = new PlateFollower(scene(0, [passing(0)]), passing(0));
        let t = 0;
        for (let i = 1; i < 60; i += 1) {
            const next = i / FOLLOW_FPS;
            if (!follower.step(scene(next, [passing(next)]))) break;
            t = next;
            expect(shiftOf(follower.box, passing(t)), `at ${t}`).toBeLessThan(0.2);
        }
        expect(t).toBeGreaterThan(1);
        expect(follower.loss).toBe("left");
    });

    it("gives up on a plain area", () => {
        const follower = new PlateFollower(scene(0, []), passing(0));
        expect(follower.step(scene(0.1, []))).toBe(false);
        expect(follower.loss).toBe("lost");
    });
});

describe("PlateTracker with frames between detections", () => {
    it("links a fast plate and keeps its path on the plate", () => {
        const tracks = run(1, (t) => [passing(t)]);
        expect(tracks).toHaveLength(1);
        expect(shiftOf(passing(0.5), passing(1))).toBeGreaterThan(2);
        const history = simplifyHistory(tracks[0]!.samples);
        expect(history[0]!.t).toBe(0);
        expect(history.at(-1)!.t).toBe(1);
        for (let i = 1; i < history.length; i += 1) expect(canBridge(history[i - 1]!, history[i]!)).toBe(true);
        for (const t of [0.3, 0.65, 0.8, 0.9]) {
            expect(shiftOf(boxAt(history, t), passing(t)), `at ${t}`).toBeLessThan(0.15);
        }
    });

    it("keeps apart two cars that pass the same spot", () => {
        const offsets = [0.5, -0.5];
        const tracks = run(1.5, (t) =>
            offsets
                .map((offset) => t + offset)
                .filter((at) => at >= 0 && at <= 1)
                .map(passing),
        );
        expect(tracks).toHaveLength(2);
        tracks.forEach((track, index) => {
            expect(track.crops.length).toBeGreaterThan(1);
            for (const sample of track.samples) {
                expect(shiftOf(sample, passing(sample.t + offsets[index]!))).toBeLessThan(0.3);
            }
        });
    });

    it("extends the path before and after a single detection", () => {
        const steady = (t: number): Rect => ({ x: 150 + 100 * t, y: 180, w: 80, h: 26 });
        const [track] = run(
            1.5,
            (t) => [steady(t)],
            (t) => t === 1,
        );
        expect(track!.seen).toEqual({ startSec: 1, endSec: 1 });
        expect(track!.samples[0]!.t).toBeCloseTo(0);
        expect(track!.samples.at(-1)!.t).toBeCloseTo(1.5);
        for (const sample of track!.samples) expect(shiftOf(sample, steady(sample.t))).toBeLessThan(0.15);
    });

    it("follows a plate through a missed detection", () => {
        const steady = (t: number): Rect => ({ x: 100 + 250 * t, y: 180, w: 80, h: 26 });
        const tracks = run(
            1,
            (t) => [steady(t)],
            (t) => t !== 0.5,
        );
        expect(tracks).toHaveLength(1);
        expect(tracks[0]!.crops).toHaveLength(2);
        expect(shiftOf(boxAt(tracks[0]!.samples, 0.5), steady(0.5))).toBeLessThan(0.15);
    });

    it("ends the path when the plate disappears", () => {
        const plate = { x: 280, y: 180, w: 80, h: 26 };
        const [track] = run(1, (t) => (t < 0.3 ? [plate] : []));
        expect(track!.samples.at(-1)!.t).toBeLessThan(0.3);
    });
});

describe("simplifyHistory", () => {
    const path = (seconds: number, x: (t: number) => number): PlateBoxSample[] =>
        Array.from({ length: seconds * FOLLOW_FPS + 1 }, (_, i) => {
            const t = i / FOLLOW_FPS;
            return { t, x: x(t), y: 100, w: 100, h: 30 };
        });

    it("keeps few samples of a steady plate", () => {
        const kept = simplifyHistory(path(10, (t) => 100 + 20 * t));
        expect(kept.length).toBeLessThan(15);
        expect(kept.at(-1)!.t).toBe(10);
    });

    it("keeps both sides of a break", () => {
        const kept = simplifyHistory([...path(1, () => 100), ...path(1, () => 900).map((s) => ({ ...s, t: s.t + 5 }))]);
        expect(kept.map((sample) => sample.t)).toEqual([0, 1, 5, 6]);
    });

    it("stays bridgeable on a long recording", () => {
        const kept = simplifyHistory(path(600, (t) => 500 + 100 * Math.sin(t)));
        for (let i = 1; i < kept.length; i += 1) expect(canBridge(kept[i - 1]!, kept[i]!)).toBe(true);
    });
});
