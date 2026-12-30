import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { TEXT_CLASSES } from "./dictionary.js";
import { parsePpm } from "./frames.js";
import { findTextRows } from "./locate.js";
import { readOverlayGps, samplePlan } from "./read.js";
import { decodeTextLine, textModelPath } from "./recognize.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const fixture = (name: string) => resolve(root, "tests/testdata", name);

// Every case decodes video and runs the recognition model.
vi.setConfig({ testTimeout: 60_000 });

describe("readOverlayGps", () => {
    it("reads coordinates and speed burned into one line", async () => {
        const track = await readOverlayGps({ path: fixture("overlay-gps/overlay-coords.mp4"), durationSec: 12 });
        expect(track.map((point) => point.t)).toEqual(Array.from({ length: 12 }, (_, t) => t));
        for (const point of track) {
            expect(point.lat).toBeCloseTo(48.1 + point.t * 0.0001, 6);
            expect(point.lon).toBeCloseTo(11.5 + point.t * 0.0001, 6);
            expect(point.speedMps).toBeCloseTo((45 + (point.t % 5)) / 3.6, 1);
        }
    });

    it("joins latitude and longitude printed on two lines", async () => {
        const track = await readOverlayGps({ path: fixture("overlay-gps/overlay-stacked.mp4"), durationSec: null });
        expect(track).toHaveLength(12);
        for (const point of track) {
            expect(point.lat).toBeCloseTo(48.1 + point.t * 0.0001, 6);
            expect(point.lon).toBeCloseTo(-11.5 - point.t * 0.0001, 6);
            expect(point.speedMps).toBeUndefined();
        }
    });

    it("returns nothing for an unreadable overlay", async () => {
        expect(await readOverlayGps({ path: fixture("overlay-gps/overlay-unreadable.mp4"), durationSec: 12 })).toEqual(
            [],
        );
    });

    it("returns nothing for a picture without an overlay", async () => {
        expect(await readOverlayGps({ path: fixture("no-gps-h264/clip-no-gps.mp4"), durationSec: null })).toEqual([]);
    });
});

describe("samplePlan", () => {
    it("samples once a second and bounds long recordings", () => {
        expect(samplePlan(60)).toEqual({ stepSec: 1, count: 60 });
        expect(samplePlan(2)?.stepSec).toBe(0.5);
        expect(samplePlan(3600)?.stepSec).toBe(5);
        expect(samplePlan(36_000)?.count).toBeLessThanOrEqual(720);
    });

    it("skips recordings too short for three readings", () => {
        expect(samplePlan(0)).toBeNull();
        expect(samplePlan(1)).toBeNull();
        expect(samplePlan(Number.NaN)).toBeNull();
    });
});

describe("decodeTextLine", () => {
    it("merges repeated classes and splits them at a blank", () => {
        const one = TEXT_CLASSES.indexOf("1");
        const steps = [one, one, 0, one, TEXT_CLASSES.length - 1];
        const data = new Float32Array(steps.length * TEXT_CLASSES.length);
        for (const [i, best] of steps.entries()) data[i * TEXT_CLASSES.length + best] = 0.5;
        expect(decodeTextLine(data, steps.length, TEXT_CLASSES.length)).toEqual({
            text: "11 ",
            confidence: [0.5, 0.5, 0.5],
        });
    });

    it("matches the model's classes", () => {
        expect(TEXT_CLASSES).toHaveLength(438);
        expect(() => decodeTextLine([], 0, 10)).toThrow("dictionary mismatch");
    });
});

describe("frames and rows", () => {
    it("rejects truncated frames", () => {
        const head = new TextEncoder().encode("P6\n2 1\n255\n");
        expect(parsePpm(Uint8Array.from([...head, 1, 2, 3]))).toBeNull();
        expect(parsePpm(Uint8Array.from([...head, 1, 2, 3, 4, 5, 6]))).toMatchObject({ width: 2, height: 1 });
    });

    it("finds no text in a flat picture", () => {
        expect(findTextRows({ data: new Uint8Array(320 * 80 * 3).fill(90), width: 320, height: 80 }, 40)).toEqual([]);
    });
});

describe("overlay reader packaging", () => {
    it("copies the reader and its model into the production image", () => {
        const dockerfile = readFileSync(resolve(root, "Dockerfile"), "utf8");
        const copied = [...dockerfile.matchAll(/^COPY (server\/\S+) /gm)].map((match) => resolve(root, match[1]!));
        const needed = [textModelPath()!, ...readdirSync(here).map((name) => resolve(here, name))];
        for (const file of needed) {
            expect(
                copied.some((path) => file.startsWith(`${path}/`)),
                file,
            ).toBe(true);
        }
        const ignored = readFileSync(resolve(root, ".dockerignore"), "utf8")
            .split("\n")
            .filter((line) => line && !line.startsWith("#"));
        expect(ignored.filter((line) => /ocr|onnx|overlay|gps|\.ts|^server\/?$|^server\/src/.test(line))).toEqual([]);
    });
});
