import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeFrames, probeFrameRate } from "./decode.js";
import { localPerception } from "./local-perception.js";
import { analysisModelPath, assertAnalysisModels, closeAnalysisModels, MODEL_FILES, type ModelName } from "./models.js";
import { analyzeFrames, localVideoAnalyzer, sourceFrames } from "./pipeline.js";
import { checkAnalysis } from "./validate.js";

const FIXTURE = resolve("../tests/testdata/following-distance/vehicle-ahead.mp4");
const SIZE = { width: 960, height: 540, facing: "front" } as const;
const PICKUP = { x: 408, y: 407, w: 107, h: 93 };

describe("analysis models", () => {
    afterAll(closeAnalysisModels);

    it("find vehicles, lights and the road in a recording", async () => {
        expect(await probeFrameRate(FIXTURE)).toBeGreaterThan(0);
        const result = await analyzeFrames(decodeFrames(FIXTURE, 960, 540, 2, 3), SIZE, 2, localPerception);
        expect(checkAnalysis({ ...result, fps: 30 }, "a").isValid).toBe(true);
        expect(result.frames.map((frame) => frame.t)).toEqual([0, 0.5, 1]);
        const frame = result.frames[0]!;
        expect(frame.vehicles.some((v) => v.type === "car" && Math.abs(v.box[0] - PICKUP.x) < 20)).toBe(true);
        expect(frame.trafficLights.length).toBeGreaterThan(0);
        expect(frame.drivableArea?.length).toBeGreaterThan(2);
    }, 60_000);

    it("take a pickup for a car", async () => {
        const judge = localPerception.vehicleType!;
        for await (const image of decodeFrames(FIXTURE, 960, 540, 2, 1)) {
            expect(await judge.judge([judge.cut(image, PICKUP)], "truck")).toBe("car");
        }
    }, 30_000);

    it("fail on a file that cannot be decoded", async () => {
        const run = localVideoAnalyzer.analyze({ ...SIZE, path: resolve("missing.mp4"), durationSec: 1 });
        await expect(run).rejects.toThrow("video decode failed");
    });

    it("decode the original at full size and fall back on the lighter copy", async () => {
        const input = { ...SIZE, width: 2560, height: 1440, path: FIXTURE, fallbackPath: FIXTURE, durationSec: 6 };
        const first = async (path: string) => {
            for await (const frame of sourceFrames({ ...input, path }, 2)) return [frame.width, frame.height];
            return null;
        };
        expect(await first(FIXTURE)).toEqual([2560, 1440]);
        expect(await first(resolve("missing.mp4"))).toEqual([1280, 720]);
    });
});

describe("analysis model packaging", () => {
    const names = Object.keys(MODEL_FILES) as ModelName[];

    it("ships every model named in the notice with its licenses", () => {
        expect(() => assertAnalysisModels()).not.toThrow();
        const dir = dirname(analysisModelPath("road")!);
        const notice = readFileSync(resolve(dir, "NOTICE"), "utf8");
        for (const name of names) {
            const hash = createHash("sha256")
                .update(readFileSync(analysisModelPath(name)!))
                .digest("hex");
            expect(notice, name).toContain(MODEL_FILES[name]);
            expect(notice, name).toContain(hash);
        }
        expect(
            readdirSync(dir)
                .filter((file) => file.endsWith(".onnx"))
                .sort(),
        ).toEqual(Object.values(MODEL_FILES).sort());
        const licenses = [...notice.matchAll(/LICENSE-[a-z-]+/g)].map(([file]) => file);
        expect(licenses.length).toBeGreaterThan(0);
        for (const file of licenses) expect(readFileSync(resolve(dir, file), "utf8")).toMatch(/License/i);
    });

    it("copies the models into the production image", () => {
        const dockerfile = readFileSync(resolve("../Dockerfile"), "utf8");
        const copied = [...dockerfile.matchAll(/^COPY (server\/\S+) /gm)].map((match) => resolve("..", match[1]!));
        expect(copied.some((path) => analysisModelPath("road")!.startsWith(`${path}/`))).toBe(true);
        const ignored = readFileSync(resolve("../.dockerignore"), "utf8")
            .split("\n")
            .filter((line) => line && !line.startsWith("#"));
        expect(ignored.filter((line) => /models|analysis|onnx|^server\/?\**$|^\*/.test(line))).toEqual([]);
    });
});
