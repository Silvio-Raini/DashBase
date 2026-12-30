import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { bandModelPath } from "./band-ocr.js";
import { ocrModelPath } from "./ocr.js";
import { assertPlateReaderFiles } from "./read.js";
import { loadCountryRegions, regionCountries } from "./regions/lookup.js";

describe("plate reader packaging", () => {
    it("finds both OCR models and every region index", () => {
        expect(() => assertPlateReaderFiles()).not.toThrow();
        for (const country of regionCountries()) {
            const index = loadCountryRegions(country)!;
            expect(index.regions.length + index.ranges.length, country).toBeGreaterThan(0);
        }
        const files = readdirSync(resolve("src/plates/regions/data")).filter((name) => name !== "manifest.json");
        expect(files).toHaveLength(regionCountries().size);
    });

    it("copies the models and the region index into the production image", () => {
        const dockerfile = readFileSync(resolve("../Dockerfile"), "utf8");
        const copied = [...dockerfile.matchAll(/^COPY (server\/\S+) /gm)].map((match) => resolve("..", match[1]!));
        const needed = [ocrModelPath()!, bandModelPath()!, resolve("src/plates/regions/data/manifest.json")];
        for (const file of needed) {
            expect(existsSync(file)).toBe(true);
            expect(
                copied.some((path) => file.startsWith(`${path}/`)),
                file,
            ).toBe(true);
        }
        const ignored = readFileSync(resolve("../.dockerignore"), "utf8")
            .split("\n")
            .filter((line) => line && !line.startsWith("#"));
        expect(ignored.filter((line) => /ocr|regions|onnx|json|^server\/?$|^server\/src/.test(line))).toEqual([]);
    });
});
