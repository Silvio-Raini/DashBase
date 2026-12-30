import { describe, expect, it } from "vitest";
import {
    type CountryEvidence,
    countryFromBandCode,
    isIsoCountry,
    isSureCountry,
    leadingCountry,
    MODEL_COUNTRIES,
    resolveCountry,
} from "./countries.js";

function scores(values: Record<string, number>): number[] {
    const out = new Array<number>(MODEL_COUNTRIES.length + 1).fill(0);
    for (const [country, score] of Object.entries(values)) {
        out[country === "?" ? MODEL_COUNTRIES.length : MODEL_COUNTRIES.indexOf(country)] = score;
    }
    return out;
}

function evidence(partial: Partial<CountryEvidence>): CountryEvidence {
    return {
        text: "12AB34",
        scores: scores({ "?": 1 }),
        hasLeftBand: false,
        hasRightBand: false,
        bandCountry: null,
        ...partial,
    };
}

describe("countryFromBandCode", () => {
    it("maps band codes to ISO 3166-1 alpha-2", () => {
        expect(["D", "NL", "PL", "I", "F"].map(countryFromBandCode)).toEqual(["DE", "NL", "PL", "IT", "FR"]);
        expect(countryFromBandCode("1")).toBe("IT");
        expect(countryFromBandCode("QQ")).toBeNull();
    });
});

describe("isIsoCountry", () => {
    it("accepts only two capital letters", () => {
        expect(MODEL_COUNTRIES.every(isIsoCountry)).toBe(true);
        expect(isIsoCountry("GER")).toBe(false);
        expect(isIsoCountry(null)).toBe(false);
    });
});

describe("resolveCountry", () => {
    it("follows a sure country head over the band code", () => {
        const sure = scores({ PL: 0.9, DE: 0.1 });
        expect(isSureCountry(sure)).toBe(true);
        expect(leadingCountry(sure)).toEqual({ countryCode: "PL", score: 0.9 });
        expect(resolveCountry(evidence({ scores: sure, hasLeftBand: true, bandCountry: "DE" }))).toBe("PL");
    });

    it("lets the band code confirm a weaker guess", () => {
        const weak = scores({ "?": 0.5, NL: 0.3, BE: 0.2 });
        expect(isSureCountry(weak)).toBe(false);
        expect(resolveCountry(evidence({ scores: weak, hasLeftBand: true, bandCountry: "BE" }))).toBe("BE");
    });

    it("accepts a weaker guess that fits the band", () => {
        expect(resolveCountry(evidence({ scores: scores({ NL: 0.45, "?": 0.4 }), hasLeftBand: true }))).toBe("NL");
        expect(resolveCountry(evidence({ scores: scores({ US: 0.45, "?": 0.4 }), hasLeftBand: true }))).toBeNull();
    });

    it("uses two bands to choose between France and Italy", () => {
        const both = evidence({ text: "AB123CD", scores: scores({ "?": 0.8, IT: 0.15, FR: 0.05 }), hasLeftBand: true });
        expect(resolveCountry({ ...both, hasRightBand: true })).toBe("IT");
    });

    it("falls back to the layout when the head knows no country", () => {
        expect(resolveCountry(evidence({ text: "BAB1234" }))).toBe("DE");
        expect(resolveCountry(evidence({}))).toBeNull();
    });
});
