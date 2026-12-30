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
}

export interface CountryLayout {
    /** Layouts with a region code, tried in order. */
    regional: readonly PlateLayout[];
    /** Layouts without a region code. They format only and never correct. */
    plain: readonly string[];
    /** Whether the region code sits in the right blue band. */
    hasBandRegion?: boolean;
    /** Whether a wide gap for the seals separates the region code from the rest. */
    hasSealGap?: boolean;
}

const prefix = (pattern: string, extra: Partial<PlateLayout> = {}): PlateLayout => ({
    pattern,
    position: "prefix",
    ...extra,
});
const embedded = (pattern: string): PlateLayout => ({ pattern, position: "embedded" });
const suffix = (pattern: string): PlateLayout => ({ pattern, position: "suffix" });

const AA999AA = "AA 999 AA";

export const COUNTRY_LAYOUTS: Readonly<Record<string, CountryLayout>> = {
    AL: { regional: [prefix("R 9999 A")], plain: [AA999AA] },
    AR: { regional: [], plain: ["AA 999 AA", "AAA 999"] },
    AT: {
        regional: [prefix("R 9{1,5}A{1,2}", { maxLength: 8 }), prefix("R A{1,5} 9{1,4}", { maxLength: 8 })],
        plain: [],
    },
    AZ: { regional: [prefix("R-AA-999")], plain: [] },
    BA: { regional: [], plain: ["A99-A-999"] },
    BE: { regional: [], plain: ["9-AAA-999", "AAA-999"] },
    BG: { regional: [prefix("R 9999 A{1,2}")], plain: [] },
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
    GR: { regional: [prefix("RA-9999")], plain: [] },
    HR: { regional: [prefix("R 9{3,4}-A{1,2}")], plain: [] },
    HU: { regional: [], plain: ["AA AA-999", "AAA-999"] },
    ID: { regional: [prefix("R 9{1,4} A{1,3}")], plain: [] },
    IE: { regional: [embedded("99[12]-R-9{1,6}"), embedded("99-R-9{1,6}")], plain: [] },
    IL: { regional: [], plain: ["999-99-999", "99-999-99"] },
    IT: { regional: [], plain: [AA999AA], hasBandRegion: true },
    LT: { regional: [], plain: ["AAA 999"] },
    LU: { regional: [], plain: ["AA 9999"] },
    LV: { regional: [], plain: ["AA-9999"] },
    MD: { regional: [prefix("R AA 999")], plain: ["AAA 999"] },
    ME: { regional: [prefix("R AA999")], plain: [] },
    MK: { regional: [prefix("R 9999 AA")], plain: [] },
    MT: { regional: [], plain: ["AAA 999"] },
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
    PT: { regional: [], plain: ["AA-99-AA", "99-AA-99", "99-99-AA", "AA-99-99"] },
    RO: { regional: [prefix("R 9{2,3} AAA")], plain: [] },
    RS: { regional: [prefix("R 9{3,4}-AA")], plain: [] },
    SE: { regional: [], plain: ["AAA 99*"] },
    SI: { regional: [prefix("R *{4,5}")], plain: [] },
    SK: { regional: [prefix("R-999AA")], plain: ["AA-999AA"] },
    TR: { regional: [prefix("R A 9{4,5}"), prefix("R AA 9{3,4}"), prefix("R AAA 9{2,3}")], plain: [] },
    UA: { regional: [prefix("R 9999 AA")], plain: [] },
    VN: { regional: [prefix("RA-99999"), prefix("RA-9999")], plain: [] },
};
