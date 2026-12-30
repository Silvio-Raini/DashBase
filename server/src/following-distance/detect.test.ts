import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
    assertVehicleModel,
    closeVehicleDetector,
    decodeDetections,
    fitsHigh,
    localVehicleScanner,
    mergeLooks,
    needsSecondLook,
    passRegion,
    sampleRate,
    vehicleModelPath,
    vehicleView,
} from "./detect.js";
import { analyzeVehicles } from "./estimate.js";

const FIXTURE = resolve("../tests/testdata/following-distance/vehicle-ahead.mp4");

describe("vehicle detector", () => {
    afterAll(closeVehicleDetector);

    it("estimates the distance ahead and finds vehicles across the full width", async () => {
        const { frames, view } = await localVehicleScanner.scan({
            path: FIXTURE,
            width: 960,
            height: 540,
            durationSec: 6,
        });
        expect(frames.map((frame) => frame.t).slice(0, 3)).toEqual([0, 0.5, 1]);
        const { segments, vehicles } = analyzeVehicles(frames, view);
        expect(segments).toHaveLength(1);
        expect(segments[0]![0]!.meters).toBeGreaterThan(5);
        expect(segments[0]![0]!.meters).toBeLessThan(8);
        const boxes = vehicles.map(({ samples }) => samples[0]!);
        expect(
            boxes.some(([, x]) => x < 0.05),
            "car at the left edge",
        ).toBe(true);
        expect(
            boxes.some(([, x, , w]) => x + w > 0.95),
            "car at the right edge",
        ).toBe(true);
    }, 60_000);

    it("fails on a file that cannot be decoded", async () => {
        const scan = localVehicleScanner.scan({
            path: resolve("missing.mp4"),
            width: 960,
            height: 540,
            durationSec: 1,
        });
        await expect(scan).rejects.toThrow("video decode failed");
    });

    it("maps model rows into the frame and keeps one box per vehicle", () => {
        const view = vehicleView(1280, 720);
        expect(view.region).toMatchObject({ x: 0, w: view.width });
        const rows = [0, 0, 400, 160, 0.1, 0, 0, 0.8, 2, 0, 400, 158, 0.6, 0, 0, 0, 500, 100, 540, 130, 0.1, 0, 0, 0];
        const lower = passRegion(view, 130);
        expect(lower.y + lower.h).toBeCloseTo(view.height);
        const boxes = decodeDetections(rows, lower);
        expect(boxes).toHaveLength(1);
        expect(boxes[0]).toMatchObject({ kind: "truck", score: 0.8, x: lower.x, y: lower.y });
        expect(boxes[0]!.w).toBeCloseTo(lower.w / 2);
        expect(boxes[0]!.h).toBeCloseTo(lower.h / 2);
    });

    it("restores the roof of a tall vehicle ahead from a second look", () => {
        const view = vehicleView(1920, 1080);
        const lower = passRegion(view, 130);
        const upper = passRegion(view, 0);
        const truck = { x: 700, y: lower.y, w: 500, h: 450, kind: "truck" as const, score: 0.7 };
        const car = { x: 1300, y: 700, w: 100, h: 80, kind: "car" as const, score: 0.7 };
        const needs = (boxes: (typeof truck | typeof car)[], isHigh = false) =>
            needsSecondLook(boxes, isHigh, lower, upper, view);
        expect(needs([car])).toBe(false);
        expect(needs([{ ...truck, x: 0, w: 300 }])).toBe(false);
        expect(needs([car, truck])).toBe(true);
        const seen = { ...truck, x: 705, y: 100, h: lower.y + 450 - 100 };
        expect(mergeLooks([truck, car], [car, seen], lower, upper)).toEqual([
            { ...truck, y: 100, h: lower.y + 450 - 100 },
            car,
        ]);
        expect(mergeLooks([truck], [car], lower, upper)).toEqual([truck]);
        const high = { ...car, y: 250 };
        expect(mergeLooks([car], [high], lower, upper), "a car above the lower pass").toEqual([car, high]);
        expect(fitsHigh([high], lower, upper, view)).toBe(true);
        expect(fitsHigh([high, car], lower, upper, view)).toBe(false);
        expect(needs([high], true)).toBe(false);
        expect(needs([{ ...high, h: upper.h - 250 }], true)).toBe(true);
        expect(needs([], true), "back to the lower pass").toBe(true);
    });

    it("samples long recordings less often", () => {
        expect(sampleRate(180)).toBe(2);
        expect(sampleRate(null)).toBe(2);
        expect(sampleRate(1200)).toBe(1.5);
        expect(sampleRate(7200)).toBe(1);
    });
});

describe("vehicle model packaging", () => {
    it("ships the model named in its notice with its license", () => {
        expect(() => assertVehicleModel()).not.toThrow();
        const file = vehicleModelPath()!;
        const notice = readFileSync(resolve(dirname(file), "NOTICE"), "utf8");
        expect(notice).toContain(createHash("sha256").update(readFileSync(file)).digest("hex"));
        expect(readFileSync(resolve(dirname(file), "LICENSE"), "utf8")).toContain("Apache License");
    });

    it("copies the model into the production image", () => {
        const dockerfile = readFileSync(resolve("../Dockerfile"), "utf8");
        const copied = [...dockerfile.matchAll(/^COPY (server\/\S+) /gm)].map((match) => resolve("..", match[1]!));
        expect(copied.some((path) => vehicleModelPath()!.startsWith(`${path}/`))).toBe(true);
        const ignored = readFileSync(resolve("../.dockerignore"), "utf8")
            .split("\n")
            .filter((line) => line && !line.startsWith("#"));
        expect(ignored.filter((line) => /models|onnx|^server\/?\**$|^\*/.test(line))).toEqual([]);
    });
});
