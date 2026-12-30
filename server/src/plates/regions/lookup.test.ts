import { beforeEach, describe, expect, it } from "vitest";
import { parsePlate } from "../format.js";
import {
    _loadedRegionCountriesForTests,
    _resetForTests,
    findRegion,
    foldRegionCode,
    loadCountryRegions,
    regionCountries,
    regionLanguage,
    regionsForCode,
} from "./lookup.js";

describe("plate region index", () => {
    beforeEach(() => _resetForTests());

    it("loads only the country a plate needs and reuses it", () => {
        expect(regionCountries().has("DE")).toBe(true);
        expect(_loadedRegionCountriesForTests()).toEqual([]);
        parsePlate("BAB1234", "DE");
        parsePlate("AB123C", "NL");
        expect(_loadedRegionCountriesForTests()).toEqual(["DE"]);
        expect(loadCountryRegions("DE")).toBe(loadCountryRegions("DE"));
    });

    it("returns null for a country without an index", () => {
        expect(loadCountryRegions("US")).toBeNull();
        expect(loadCountryRegions("../DE")).toBeNull();
        expect(loadCountryRegions(null)).toBeNull();
    });

    it("exposes every dataset field in both languages", () => {
        expect(findRegion(loadCountryRegions("DE")!, "K")).toEqual({
            countryCode: "DE",
            code: "K",
            folded: "K",
            position: "prefix",
            codeType: "letters",
            isActive: true,
            regionName: { en: "City of Cologne", de: "Stadt Köln" },
            parentRegion: { en: "North Rhine-Westphalia", de: "Nordrhein-Westfalen" },
        });
    });

    it("matches a code without diacritics only when one region fits", () => {
        const index = loadCountryRegions("DE")!;
        expect(foldRegionCode("DÜW")).toBe("DUW");
        expect(findRegion(index, "DUW")?.code).toBe("DÜW");
        const serbia = loadCountryRegions("RS")!;
        expect(findRegion(serbia, "BC")).toBeNull();
        expect(findRegion(serbia, "BČ")?.code).toBe("BČ");
    });

    it("resolves a code inside a block to that code", () => {
        const brazil = loadCountryRegions("BR")!;
        expect(findRegion(brazil, "ABC")).toMatchObject({
            code: "ABC",
            folded: "ABC",
            position: "prefix",
            codeType: "letters",
            isActive: false,
            regionName: { en: "Paraná" },
            parentRegion: { de: "Brasilien" },
        });
        const mexico = loadCountryRegions("MX")!;
        expect(findRegion(mexico, "DD", "prefix")).toBeNull();
        expect(findRegion(mexico, "DD", "prefix", "truck")?.regionName.en).toBe("Chihuahua");
        expect(regionsForCode(mexico, "DD").length).toBeGreaterThan(1);
    });

    it("reads the language from a tag or header", () => {
        expect(regionLanguage("en-US,en;q=0.9")).toBe("en");
        expect(regionLanguage("de")).toBe("de");
        expect(regionLanguage("fr")).toBeNull();
        expect(regionLanguage(undefined)).toBeNull();
    });
});
