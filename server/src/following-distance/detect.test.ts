import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
    assertVehicleModel,
    closeVehicleDetector,
    decodeDetections,
    localVehicleScanner,
    sampleRate,
    vehicleModelPath,
    vehicleView,
} from "./detect.js";
import { estimateFollowingDistance } from "./estimate.js";

const FIXTURE = resolve("../tests/testdata/following-distance/vehicle-ahead.mp4");

describe("vehicle detector", () => {
    afterAll(closeVehicleDetector);

    it("finds the vehicle ahead in a recording and estimates its distance", async () => {
        const { frames, view } = await localVehicleScanner.scan({
            path: FIXTURE,
            width: 960,
            height: 540,
            durationSec: 6,
        });
        expect(frames.map((frame) => frame.t).slice(0, 3)).toEqual([0, 0.5, 1]);
        const segments = estimateFollowingDistance(frames, view);
        expect(segments).toHaveLength(1);
        expect(segments[0]![0]!.meters).toBeGreaterThan(5);
        expect(segments[0]![0]!.meters).toBeLessThan(8);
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
        const rows = [0, 0, 240, 192, 0.1, 0, 0, 0.8, 2, 0, 240, 190, 0.6, 0, 0, 0, 300, 100, 340, 130, 0.1, 0, 0, 0];
        const boxes = decodeDetections(rows, view);
        expect(boxes).toHaveLength(1);
        expect(boxes[0]).toMatchObject({ kind: "truck", score: 0.8, x: view.region.x, y: view.region.y });
        expect(boxes[0]!.w).toBeCloseTo(view.region.w / 2);
        expect(boxes[0]!.h).toBeCloseTo(view.region.h / 2);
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
