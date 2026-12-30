import { describe, expect, it } from "vitest";
import {
    ambiguousPrefixLengths,
    compactPlateText,
    guessCountry,
    isOutsidePlateText,
    isPlausiblePlate,
    parseBandRegion,
    parseInscription,
    parsePlate,
} from "./format.js";
import { COUNTRY_LAYOUTS } from "./layouts.js";
import { regionCountries } from "./regions/lookup.js";

describe("parsePlate", () => {
    it("splits a German prefix from the rest and names the region", () => {
        const parsed = parsePlate("NISH2004", "DE");
        expect(parsed).toMatchObject({ plate: "NI SH 2004", compact: "NISH2004", isKnownLayout: true });
        expect(parsed.region).toMatchObject({
            code: "NI",
            regionName: { de: "Landkreis Nienburg/Weser", en: "District of Nienburg/Weser" },
            parentRegion: { de: "Niedersachsen", en: "Lower Saxony" },
            isActive: true,
        });
    });

    it("keeps the suffix of an electric German plate", () => {
        expect(parsePlate("WOBKT482E", "DE").plate).toBe("WOB KT 482E");
    });

    it("prefers a one-letter German code when nothing else decides the split", () => {
        expect(ambiguousPrefixLengths("BAB1234", "DE")).toEqual([1, 2]);
        expect(parsePlate("BAB1234", "DE").plate).toBe("B AB 1234");
        expect(ambiguousPrefixLengths("NISH2004", "DE")).toEqual([]);
    });

    it("follows a measured or typed split", () => {
        expect(parsePlate("BAB1234", "DE", { prefixLength: 2 }).plate).toBe("BA B 1234");
        expect(parsePlate("BA B 1234", "DE", { prefixLength: 1 }).plate).toBe("BA B 1234");
    });

    it.each([
        ["ZH123456", "CH", "ZH 123456", "ZH"],
        ["W12345A", "AT", "W 12345A", "W"],
        ["1234AB7", "BY", "1234 AB-7", "7"],
        ["1AB2345", "CZ", "1AB 2345", "A"],
        ["231D12345", "IE", "231-D-12345", "D"],
        ["34ABC123", "TR", "34 ABC 123", "34"],
        ["AB12CDE", "GB", "AB12 CDE", "AB"],
        ["WA12345", "PL", "WA 12345", "WA"],
        ["123ABC75", "FR", "123 ABC 75", "75"],
        ["ABC1D23", "BR", "ABC1D23", "ABC"],
        ["RIO1234", "BR", "RIO-1234", "RIO"],
        ["ABC123D", "MX", "ABC-123-D", "AB"],
        ["ZPA123D", "MX", "ZPA-123-D", "ZPA"],
        ["DD1234E", "MX", "DD-1234-E", "DD"],
        ["A123BHA", "MX", "A-123-BHA", "BHA"],
        ["123CH456", "MX", "123-CH-456", "CH"],
        ["Y123DA", "MX", "Y123DA", "DA"],
        ["Z123AB", "MX", "Z123AB", "AB"],
        ["S123ABC", "AU", "S123 ABC", "S"],
        ["XQ12AA", "AU", "XQ 12 AA", "Q"],
        ["G1234A", "GI", "G 1234 A", "G"],
        ["AY1234", "GG", "AY 1234", "AY"],
        ["PU123A", "SG", "PU 123A", "PU"],
        ["TAXI001G", "MT", "TAXI 001 G", "G"],
        ["L123456", "PT", "L-123456", "L"],
        ["R12345", "IS", "R 12345", "R"],
    ])("places the region code of %s in %s", (raw, country, plate, code) => {
        const parsed = parsePlate(raw, country);
        expect(parsed.plate).toBe(plate);
        expect(parsed.region?.code).toBe(code);
    });

    it.each([
        ["8AB1234", "DE", "B AB 1234"],
        ["0LAB1234", "DE", "OL AB 1234"],
        ["WOBAB1S4", "DE", "WOB AB 154"],
        ["O1ABC123", "TR", "01 ABC 123"],
        ["1234ABI", "BY", "1234 AB-1"],
        ["15B2345", "CZ", "1SB 2345"],
    ])("corrects look-alike characters in %s", (raw, country, plate) => {
        const parsed = parsePlate(raw, country);
        expect(parsed.plate).toBe(plate);
        expect(parsed.corrections).toBe(1);
    });

    it("leaves look-alike characters alone when no valid region code results", () => {
        expect(parsePlate("QQ1X", "DE")).toMatchObject({ plate: "QQ1X", region: null, corrections: 0 });
        expect(parsePlate("8AB1234", "DE", { canCorrect: false })).toMatchObject({ plate: "8AB1234", region: null });
        expect(parsePlate("A8123CD", "FR")).toMatchObject({ plate: "A8123CD", isKnownLayout: false });
    });

    it("prefers an active code over a retired one", () => {
        expect(parsePlate("KK1234AB", "UA").region).toMatchObject({ isActive: true, regionName: { en: "Kyiv" } });
        expect(parsePlate("OLDA123", "DE").region?.code).toBe("OL");
        expect(parsePlate("OLD A 123", "DE").region).toMatchObject({ code: "OLD", isActive: false });
    });

    it("tells apart the same letters in different Mexican series", () => {
        expect(parsePlate("DDA123B", "MX").region?.regionName.en).toBe("Baja California Sur");
        expect(parsePlate("DD1234B", "MX").region?.regionName.en).toBe("Chihuahua");
        // Two states share FY on trucks.
        expect(parsePlate("FY1234B", "MX").region).toBeNull();
    });

    it("leaves plates outside a regional series without a region", () => {
        expect(parsePlate("SAV1234", "BR")).toMatchObject({ plate: "SAV-1234", region: null });
        expect(parsePlate("SBA1234A", "SG")).toMatchObject({ plate: "SBA 1234A", region: null });
        expect(parsePlate("AA12BB", "PT")).toMatchObject({ plate: "AA-12-BB", region: null });
        expect(parsePlate("JO123", "IS")).toMatchObject({ plate: "JO 123", region: null });
        expect(parsePlate("CA12BB", "AU")).toMatchObject({ plate: "CA 12 BB", region: null });
    });

    it("formats layouts without a region", () => {
        expect(parsePlate("AB123CD", "FR")).toMatchObject({ plate: "AB-123-CD", region: null });
        expect(parsePlate("AB123C", "NL").plate).toBe("AB-123-C");
    });

    it("keeps the text of a country without layouts", () => {
        expect(parsePlate("7abc123", "US")).toMatchObject({ plate: "7ABC123", region: null, isKnownLayout: false });
        expect(parsePlate("7ABC123", null).plate).toBe("7ABC123");
    });

    it("has a layout for every vendored country", () => {
        for (const country of regionCountries()) {
            const layouts = COUNTRY_LAYOUTS[country];
            expect(
                Boolean(layouts && (layouts.regional.length > 0 || layouts.hasBandRegion || layouts.inscription)),
                country,
            ).toBe(true);
        }
    });
});

describe("parseBandRegion", () => {
    it("reads the region in the right band", () => {
        expect(parseBandRegion("75", "FR")?.regionName.en).toBe("Paris");
        expect(parseBandRegion("7S", "FR")?.code).toBe("75");
        expect(parseBandRegion("2A", "FR")?.code).toBe("2A");
        expect(parseBandRegion("M1", "IT")?.code).toBe("MI");
    });

    it("ignores countries without a region band", () => {
        expect(parseBandRegion("B", "DE")).toBeNull();
        expect(parseBandRegion("00", "FR")).toBeNull();
    });
});

describe("parseInscription", () => {
    it("finds a province by its printed name", () => {
        expect(parseInscription("PHNOMPENH", "KH")?.code).toBe("PHNOM PENH");
        expect(parseInscription("PHNOMPENHE", "KH")?.code).toBe("PHNOM PENH");
        expect(parseInscription("POLICE", "KH")).toBeNull();
    });

    it("finds a province by its printed number", () => {
        expect(parseInscription("01", "TH")?.regionName.en).toBe("Bangkok");
        expect(parseInscription("O1", "TH")).toBeNull();
        expect(parseInscription("01", "DE")).toBeNull();
    });

    it("knows which codes sit outside the plate text", () => {
        expect(isOutsidePlateText("SIEM REAP", "KH")).toBe(true);
        expect(isOutsidePlateText("75", "FR")).toBe(true);
        expect(isOutsidePlateText("NI", "DE")).toBe(false);
    });
});

describe("guessCountry", () => {
    it("names a country only for a distinctive layout", () => {
        expect(guessCountry("BAB1234", true)).toBe("DE");
        expect(guessCountry("AB12CDE", true)).toBe("GB");
        expect(guessCountry("1234BCD", true)).toBe("ES");
        expect(guessCountry("ZH123456", true)).toBe("CH");
        expect(guessCountry("ZH123456", false)).toBeNull();
        expect(guessCountry("12AB34", true)).toBeNull();
    });
});

describe("isPlausiblePlate", () => {
    it("rejects text that is too short or too long", () => {
        expect(isPlausiblePlate(compactPlateText("a-1"))).toBe(false);
        expect(isPlausiblePlate(compactPlateText("b ab 1234"))).toBe(true);
        expect(isPlausiblePlate("ABCDEFGHIJKLM")).toBe(false);
    });
});
