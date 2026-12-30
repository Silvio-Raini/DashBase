import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    fitText,
    NEUTRAL_PLATE,
    plateDesign,
    plateDesignCountry,
    plateLineText,
    plateScreenScale,
    splitFirstGroup,
    splitInHalf,
} from "./plate-design.js";

function designOf(country: string | null, number = "AB 123 CD") {
    return plateDesign({ country, number });
}

/** The countries the server's plate reader names. */
function readerCountries(): string[] {
    const source = readFileSync("server/src/plates/countries.ts", "utf8");
    const list = /MODEL_COUNTRIES[^=]*=\s*\(([\s\S]*?)\)\.split/.exec(source)?.[1] ?? "";
    return list.match(/\b[A-Z]{2}\b/g) ?? [];
}

describe("plateDesign", () => {
    it("knows every country the plate reader supports", () => {
        const countries = readerCountries();
        expect(countries.length).toBeGreaterThan(50);
        for (const country of countries) {
            const design = designOf(country);
            expect(design, country).not.toBe(NEUTRAL_PLATE);
            expect(design.width / design.height, country).toBeGreaterThan(1.5);
            expect(design.ground, country).not.toBe(design.ink);
        }
    });

    it("draws German and Polish plates with their EU band", () => {
        expect(designOf("DE")).toMatchObject({ width: 520, height: 110, mark: "seals-de" });
        expect(designOf("DE").left).toMatchObject({ code: "D", emblem: "eu", paint: "euBlue" });
        expect(designOf("PL").left).toMatchObject({ code: "PL", emblem: "eu", paint: "euBlue" });
    });

    it("gives other countries their own paint and format", () => {
        expect(designOf("NL").ground).toBe("yellow");
        expect(designOf("BE").ink).toBe("ruby");
        expect(designOf("MY")).toMatchObject({ ground: "black", ink: "white" });
        expect(designOf("US")).toMatchObject({ width: 305, height: 152 });
    });

    it("keeps the format of a country for short and long numbers", () => {
        for (const country of ["DE", "PL", "FR", "BR"]) {
            const short = designOf(country, "B 1");
            const long = designOf(country, "ABC DEFG 123456");
            expect([short.width, short.height], country).toEqual([long.width, long.height]);
        }
    });

    it("follows the series the number belongs to", () => {
        expect(designOf("PT", "12-AB-34").right?.paint).toBe("yellow");
        expect(designOf("PT", "AB-12-CD").right).toBeUndefined();
        expect(designOf("FR", "AB-123-CD").right?.hasRegionCode).toBe(true);
        expect(designOf("FR", "123 ABC 75").right).toBeUndefined();
        expect(designOf("BR", "ABC1D23").top?.text).toBe("BRASIL");
        expect(designOf("BR", "ABC-1234").ground).toBe("grey");
    });

    it("falls back to the neutral plate for an unknown country", () => {
        for (const country of [null, "", "ZZ", "Narnia", "toString"]) {
            expect(plateDesignCountry({ country, number: "AB 123" }), String(country)).toBeNull();
            expect(designOf(country)).toBe(NEUTRAL_PLATE);
        }
        expect(plateDesignCountry({ country: " pl ", number: "KR 12345" })).toBe("PL");
    });
});

describe("plateLineText", () => {
    it("prints the fixed text or the stored region", () => {
        const input = { number: "70-1234", country: "TH", regionCode: "01", regionName: "Bangkok", city: null };
        expect(plateLineText({ text: "THAILAND" }, input)).toBe("THAILAND");
        expect(plateLineText({ region: "code" }, input)).toBe("01");
        expect(plateLineText({ region: "place" }, input)).toBe("BANGKOK");
        expect(plateLineText({ region: "place" }, { number: "A", country: "US", city: "Texas" })).toBe("TEXAS");
        expect(plateLineText(undefined, input)).toBe("");
    });
});

describe("fitText", () => {
    it("keeps short text at full size", () => {
        const fit = fitText("B 1", 70, 400);
        expect(fit.baseline).toBeCloseTo(35);
        expect(fit.width).toBeLessThan(400);
    });

    it("squeezes and then shrinks text that is too wide", () => {
        const natural = fitText("ABC 1234", 70, Number.POSITIVE_INFINITY);
        const squeezed = fitText("ABC 1234", 70, natural.width * 0.9);
        expect(squeezed.width).toBeCloseTo(natural.width * 0.9);
        expect(squeezed.fontSize).toBeCloseTo(natural.fontSize);
        const shrunk = fitText("ABC 1234", 70, natural.width * 0.5);
        expect(shrunk.width).toBeCloseTo(natural.width * 0.5);
        expect(shrunk.fontSize).toBeLessThan(natural.fontSize);
    });
});

describe("splitFirstGroup", () => {
    it("splits at the first separator and keeps it", () => {
        expect(splitFirstGroup("B AB 1234", designOf("DE"))).toEqual({ head: "B", gap: " ", tail: "AB 1234" });
        expect(splitFirstGroup("BA-123AB", designOf("SK"))).toEqual({ head: "BA", gap: "-", tail: "123AB" });
    });

    it("finds the first group of a number without separators", () => {
        expect(splitFirstGroup("BAB1234", designOf("DE"), "B")?.head).toBe("B");
        expect(splitFirstGroup("KR12345", designOf("PL"), "KR")?.head).toBe("KR");
        expect(splitFirstGroup("WXY1A23", designOf("PL"), "W")?.head).toBe("WXY");
        expect(splitFirstGroup("K1ABCD", designOf("PL"))?.head).toBe("K1");
        expect(splitFirstGroup("1AB2345", designOf("CZ"), "A")?.head).toBe("1AB");
    });

    it("leaves a number whole when no group is known", () => {
        expect(splitFirstGroup("BAB1234", designOf("DE"))).toBeNull();
    });
});

describe("splitInHalf", () => {
    it("breaks at a space near the middle or between characters", () => {
        expect(splitInHalf("ABCDEF GHIJK")).toEqual({ head: "ABCDEF", gap: " ", tail: "GHIJK" });
        expect(splitInHalf("ABCDEFGH")).toEqual({ head: "ABCD", gap: "", tail: "EFGH" });
    });
});

describe("plateScreenScale", () => {
    it("narrows short plates without shrinking them in full proportion", () => {
        expect(plateScreenScale(designOf("DE"))).toBe(1);
        const scale = plateScreenScale(designOf("US"));
        expect(scale).toBeLessThan(1);
        expect(scale).toBeGreaterThan(305 / 520);
    });
});
