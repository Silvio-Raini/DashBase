import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractEmbeddedTelemetry } from "./node-gps.js";

describe("extractEmbeddedTelemetry", () => {
    it("reads the synthetic VIOFO sample", async () => {
        const bytes = readFileSync(new URL("../parsers/__fixtures__/novatek/synthetic-viofo.mp4", import.meta.url));
        const file = new File([bytes], "synthetic-viofo.mp4", { type: "video/mp4" });
        const { points, events } = await extractEmbeddedTelemetry(file);
        expect(points.length).toBeGreaterThan(0);
        expect(points[0]?.t).toBe(0);
        expect(points[0]?.lat).toBeGreaterThan(-90);
        expect(points[0]?.lat).toBeLessThan(90);
        expect(points.some((point) => point.speedMps !== undefined)).toBe(true);
        expect(Array.isArray(events)).toBe(true);
    });
});
