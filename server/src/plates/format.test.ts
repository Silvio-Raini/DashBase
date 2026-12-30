import { describe, expect, it } from "vitest";
import { parsePlateText } from "./format.js";
import { mergePlateHits } from "./merge.js";

describe("parsePlateText", () => {
    it("reads a German plate and the district city", () => {
        expect(parsePlateText("B AB 1234")).toEqual({
            number: "B AB 1234",
            compact: "BAB1234",
            country: "DE",
            city: "Berlin",
        });
    });

    it("reads a compact German plate", () => {
        expect(parsePlateText("MXY987")).toMatchObject({ country: "DE", city: "München", number: "M XY 987" });
    });

    it("prefers a one-letter district when the compact form is ambiguous", () => {
        expect(parsePlateText("BAB1234")).toMatchObject({ country: "DE", city: "Berlin", number: "B AB 1234" });
    });

    it("reads a Swiss canton from the plate", () => {
        expect(parsePlateText("ZH 123456")).toMatchObject({ country: "CH", city: "Zürich" });
    });

    it("keeps an unknown format without inventing a city", () => {
        expect(parsePlateText("AB12CDE")).toMatchObject({ compact: "AB12CDE", city: null });
    });

    it("rejects a line that is too short to be a plate", () => {
        expect(parsePlateText("A1")).toBeNull();
    });
});

describe("mergePlateHits", () => {
    it("joins the same number into one time span and keeps the best box", () => {
        const merged = mergePlateHits([
            {
                t: 0.5,
                number: "B AB 1234",
                country: "DE",
                city: "Berlin",
                confidence: 0.4,
                boxX: 10,
                boxY: 10,
                boxW: 40,
                boxH: 12,
            },
            {
                t: 1,
                number: "B AB 1234",
                country: "DE",
                city: "Berlin",
                confidence: 0.9,
                boxX: 12,
                boxY: 11,
                boxW: 42,
                boxH: 13,
            },
        ]);
        expect(merged).toHaveLength(1);
        expect(merged[0]).toMatchObject({ startSec: 0.5, endSec: 1, confidence: 0.9, boxX: 12 });
    });

    it("keeps two plates from the same frame as separate readings", () => {
        const merged = mergePlateHits([
            {
                t: 0.5,
                number: "B AB 1234",
                country: "DE",
                city: "Berlin",
                confidence: 0.8,
                boxX: 20,
                boxY: 40,
                boxW: 80,
                boxH: 20,
            },
            {
                t: 0.5,
                number: "M XY 987",
                country: "DE",
                city: "München",
                confidence: 0.7,
                boxX: 200,
                boxY: 42,
                boxW: 80,
                boxH: 20,
            },
            {
                t: 1,
                number: "B AB 1234",
                country: "DE",
                city: "Berlin",
                confidence: 0.85,
                boxX: 24,
                boxY: 40,
                boxW: 80,
                boxH: 20,
            },
            {
                t: 1,
                number: "M XY 987",
                country: "DE",
                city: "München",
                confidence: 0.75,
                boxX: 204,
                boxY: 42,
                boxW: 80,
                boxH: 20,
            },
        ]);
        expect(merged).toHaveLength(2);
        expect(merged.map((reading) => reading.number).sort()).toEqual(["B AB 1234", "M XY 987"]);
        expect(merged.every((reading) => reading.startSec === 0.5 && reading.endSec === 1)).toBe(true);
    });

    it("keeps two boxes from the same frame separate even when the numbers match", () => {
        const merged = mergePlateHits([
            {
                t: 0.5,
                number: "B AB 1234",
                country: "DE",
                city: "Berlin",
                confidence: 0.8,
                boxX: 20,
                boxY: 40,
                boxW: 80,
                boxH: 20,
            },
            {
                t: 0.5,
                number: "B AB 1234",
                country: "DE",
                city: "Berlin",
                confidence: 0.7,
                boxX: 200,
                boxY: 42,
                boxW: 80,
                boxH: 20,
            },
        ]);
        expect(merged).toHaveLength(2);
        expect(merged.map((reading) => reading.boxX).sort((a, b) => a - b)).toEqual([20, 200]);
    });
});
