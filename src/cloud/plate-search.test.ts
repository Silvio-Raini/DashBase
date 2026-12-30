import { describe, expect, it } from "vitest";
import { plateMatchesQuery } from "./plate-search.js";

const berlin = { number: "B AB 1234", country: "DE", city: "Berlin" };
const munich = { number: "M XY 987", country: "DE", city: "München" };
const zurich = { number: "ZH 123456", country: "CH", city: "Zürich" };
const unknown = { number: "AB12CDE", country: null, city: null };

describe("plateMatchesQuery", () => {
    it("keeps every plate when the query is empty", () => {
        expect(plateMatchesQuery(berlin, "  ")).toBe(true);
    });

    it("finds a plate by number with or without spaces", () => {
        expect(plateMatchesQuery(berlin, "b ab 1234")).toBe(true);
        expect(plateMatchesQuery(berlin, "BAB1234")).toBe(true);
        expect(plateMatchesQuery(berlin, "XY")).toBe(false);
    });

    it("finds plates by country name or code", () => {
        expect(plateMatchesQuery(berlin, "Germany")).toBe(true);
        expect(plateMatchesQuery(berlin, "Deutschland")).toBe(true);
        expect(plateMatchesQuery(berlin, "DE")).toBe(true);
        expect(plateMatchesQuery(zurich, "Schweiz")).toBe(true);
        expect(plateMatchesQuery(berlin, "France")).toBe(false);
    });

    it("finds plates by region and parent region", () => {
        const plate = {
            number: "NI SH 2004",
            country: "DE",
            city: null,
            regionName: "Landkreis Nienburg/Weser",
            parentRegion: "Niedersachsen",
        };
        expect(plateMatchesQuery(plate, "nienburg")).toBe(true);
        expect(plateMatchesQuery(plate, "Niedersachsen")).toBe(true);
        expect(plateMatchesQuery(plate, "Bayern")).toBe(false);
    });

    it("finds plates by city alone, including umlauts", () => {
        expect(plateMatchesQuery(berlin, "Berlin")).toBe(true);
        expect(plateMatchesQuery(munich, "munchen")).toBe(true);
        expect(plateMatchesQuery(munich, "München")).toBe(true);
        expect(plateMatchesQuery(berlin, "Hamburg")).toBe(false);
        expect(plateMatchesQuery(unknown, "Berlin")).toBe(false);
    });
});
