import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractEmbeddedGps } from "./node-gps.js";

describe("extractEmbeddedGps", () => {
    it("reads the synthetic VIOFO sample", async () => {
        const bytes = readFileSync(new URL("../parsers/__fixtures__/novatek/synthetic-viofo.mp4", import.meta.url));
        const file = new File([bytes], "synthetic-viofo.mp4", { type: "video/mp4" });
        const points = await extractEmbeddedGps(file);
        expect(points.length).toBeGreaterThan(0);
        expect(points[0]?.t).toBe(0);
        expect(points[0]?.lat).toBeGreaterThan(-90);
        expect(points[0]?.lat).toBeLessThan(90);
    });
});
