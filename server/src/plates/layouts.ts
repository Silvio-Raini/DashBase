import type { RegionPosition } from "./regions/lookup.js";

/**
 * One plate layout. Tokens: `R` region code, `A` letter, `9` digit,
 * `*` either, `[EH]` one of these. A token may carry `?` or `{min,max}`.
 * Spaces and hyphens separate groups in the output.
 */
export interface PlateLayout {
    pattern: string;
    /** Where `R` sits. Absent for layouts without a region code. */
    position?: RegionPosition;
    /** Longest accepted plate without separators. */
    maxLength?: number;
    /** Limits the length of `R` below what the index holds. */
    codeLength?: readonly [number, number];
    /** Accepts only exact matches, for layouts too loose to justify a correction. */
    isExactOnly?: boolean;
    /** Limits `R` to the codes of one plate series in the index. */
    series?: string;
}

/** Where a country prints its region outside the plate text and the blue bands. */
export type InscriptionPlace = "bottom" | "top-right";

export interface CountryLayout {
    /** Layouts with a region code, tried in order. */
    regional: readonly PlateLayout[];
    /** Layouts without a region code. They format only and never correct. */
    plain: readonly string[];
    /** Whether the region code sits in the right blue band. */
    hasBandRegion?: boolean;
    /** Where the region is printed beside the plate text. */
    inscription?: InscriptionPlace;
    /** Whether a wide gap for the seals separates the region code from the rest. */
    hasSealGap?: boolean;
}

const prefix = (pattern: string, extra: Partial<PlateLayout> = {}): PlateLayout => ({
    pattern,
    position: "prefix",
    ...extra,
});
const embedded = (pattern: string, extra: Partial<PlateLayout> = {}): PlateLayout => ({
    pattern,
    position: "embedded",
    ...extra,
});
const suffix = (pattern: string, extra: Partial<PlateLayout> = {}): PlateLayout => ({
    pattern,
    position: "suffix",
    ...extra,
});
const EXACT = { isExactOnly: true };
/** Blocks cover nearly every code, so a correction would prove nothing. */
const block = (series: string, length: number): Partial<PlateLayout> => ({
    series,
    codeLength: [length, length],
    isExactOnly: true,
});

const AA999AA = "AA 999 AA";

export const COUNTRY_LAYOUTS: Readonly<Record<string, CountryLayout>> = {
    AL: { regional: [prefix("R 9999 A")], plain: [AA999AA] },
    AR: { regional: [], plain: ["AA 999 AA", "AAA 999"] },
    AT: {
        regional: [prefix("R 9{1,5}A{1,2}", { maxLength: 8 }), prefix("R A{1,5} 9{1,4}", { maxLength: 8 })],
        plain: [],
    },
    AU: {
        regional: [prefix("R999 AAA", EXACT), embedded("[XY]R 99 AA", EXACT)],
        plain: ["AA 99 AA", "AAA 99A", "AAA 999", "999 AAA", "999 AA9", "9AA 9AA", "9AAA 999", "A 99 AA"],
    },
    AZ: { regional: [prefix("R-AA-999")], plain: [] },
    BA: { regional: [], plain: ["A99-A-999"] },
    BE: { regional: [], plain: ["9-AAA-999", "AAA-999"] },
    BG: { regional: [prefix("R 9999 A{1,2}")], plain: [] },
    BR: {
        regional: [
            prefix("R9A99", { ...EXACT, codeLength: [3, 3] }),
            prefix("R-9999", { ...EXACT, codeLength: [3, 3] }),
        ],
        plain: ["AAA9A99", "AAA-9999"],
    },
    BY: { regional: [suffix("9999 AA-R")], plain: [] },
    CH: { regional: [prefix("R [123456789]9{0,5}")], plain: [] },
    CY: { regional: [], plain: ["AAA 999"] },
    CZ: {
        regional: [embedded("9R* 9999"), embedded("9R* 99999"), prefix("R A{1,2} 99-99")],
        plain: [],
    },
    DE: {
        regional: [
            prefix("R A{1,2} [123456789]9{0,3}", { maxLength: 8 }),
            prefix("R A{1,2} [123456789]9{0,3}[EH]", { maxLength: 9 }),
        ],
        plain: [],
        hasSealGap: true,
    },
    DK: { regional: [], plain: ["AA 99 999"] },
    EE: { regional: [], plain: ["999 AAA"] },
    ES: { regional: [prefix("R 9999 A{1,2}")], plain: ["9999 AAA"] },
    FI: { regional: [], plain: ["AAA-999"] },
    FR: {
        // Plates before 2009 carry the same département number at the end.
        regional: [{ pattern: "9{1,4} A{1,3} R", position: "blue_band_right" }],
        plain: ["AA-999-AA"],
        hasBandRegion: true,
    },
    GB: { regional: [prefix("R99 AAA"), embedded("AR 9{1,4}")], plain: [] },
    GE: { regional: [], plain: ["AA-999-AA"] },
    GG: { regional: [prefix("R 9{1,4}", EXACT)], plain: ["9{4,5}"] },
    GI: { regional: [prefix("R 9999 A", EXACT), prefix("R 9{3,5}", EXACT)], plain: [] },
    GR: { regional: [prefix("RA-9999")], plain: [] },
    HR: { regional: [prefix("R 9{3,4}-A{1,2}")], plain: [] },
    HU: { regional: [], plain: ["AA AA-999", "AAA-999"] },
    ID: { regional: [prefix("R 9{1,4} A{1,3}")], plain: [] },
    IE: { regional: [embedded("99[12]-R-9{1,6}"), embedded("99-R-9{1,6}")], plain: [] },
    IL: { regional: [], plain: ["999-99-999", "99-999-99"] },
    IS: { regional: [prefix("R 9{3,5}", EXACT)], plain: ["AA A99", "AA 999"] },
    IT: { regional: [], plain: [AA999AA], hasBandRegion: true },
    KH: { regional: [], plain: ["9A{1,2}-9999"], inscription: "bottom" },
    LT: { regional: [], plain: ["AAA 999"] },
    LU: { regional: [], plain: ["AA 9999"] },
    LV: { regional: [], plain: ["AA-9999"] },
    MD: { regional: [prefix("R AA 999")], plain: ["AAA 999"] },
    ME: { regional: [prefix("R AA999")], plain: [] },
    MK: { regional: [prefix("R 9999 AA")], plain: [] },
    MT: { regional: [suffix("[T][A][X][I] 999 R", EXACT)], plain: ["AAA 999"] },
    MX: {
        regional: [
            prefix("R-999-A", block("car", 3)),
            prefix("RA-999-A", block("car", 2)),
            prefix("R-9999-A", block("truck", 2)),
            embedded("99-R-99", block("bus", 3)),
            embedded("9R-999-A", block("trailer", 2)),
            embedded("A99-R-9", block("border", 3)),
            suffix("A-999-R", block("taxi", 3)),
            embedded("9-R-99A", block("public-truck", 3)),
            embedded("999-R-999", block("metro", 2)),
            prefix("R-9-A", block("classic", 2)),
            suffix("[Y]999R", block("demo-y", 2)),
            embedded("[Z]999R", block("demo-z", 2)),
        ],
        plain: ["AAA-99-99", "AA-99-999", "A99-AAA", "999-AAA"],
    },
    MY: { regional: [prefix("RA{0,2} 9{1,4}A?")], plain: [] },
    NL: {
        regional: [],
        plain: [
            "AA-99-99",
            "99-99-AA",
            "99-AA-99",
            "AA-99-AA",
            "AA-AA-99",
            "99-AA-AA",
            "99-AAA-9",
            "9-AAA-99",
            "AA-999-A",
            "A-999-AA",
            "AAA-99-A",
            "A-99-AAA",
            "9-AA-999",
            "999-AA-9",
        ],
    },
    NO: { regional: [prefix("R 99999")], plain: ["AA 99999"] },
    PL: {
        regional: [
            prefix("R 9*{3,4}", { maxLength: 8, codeLength: [2, 3] }),
            // An unlisted district still names its voivodeship in the first letter.
            prefix("RA{1,2} 9*{3,4}", { maxLength: 8, codeLength: [1, 1], isExactOnly: true }),
        ],
        plain: [],
    },
    // Only trailers carry a district code.
    PT: { regional: [prefix("R-9{3,6}", EXACT)], plain: ["AA-99-AA", "99-AA-99", "99-99-AA", "AA-99-99"] },
    RO: { regional: [prefix("R 9{2,3} AAA")], plain: [] },
    RS: { regional: [prefix("R 9{3,4}-AA")], plain: [] },
    SE: { regional: [], plain: ["AAA 99*"] },
    SG: { regional: [prefix("R 9{1,4}A", EXACT)], plain: ["A{1,3} 9{1,4}A"] },
    SI: { regional: [prefix("R *{4,5}")], plain: [] },
    SK: { regional: [prefix("R-999AA")], plain: ["AA-999AA"] },
    // Bus and truck plates; car plates use Thai letters.
    TH: { regional: [], plain: ["99-9999"], inscription: "top-right" },
    TR: { regional: [prefix("R A 9{4,5}"), prefix("R AA 9{3,4}"), prefix("R AAA 9{2,3}")], plain: [] },
    UA: { regional: [prefix("R 9999 AA")], plain: [] },
    VN: { regional: [prefix("RA-99999"), prefix("RA-9999")], plain: [] },
};
