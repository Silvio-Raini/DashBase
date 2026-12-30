import { guessCountry, parsePlate } from "./format.js";

/** Country head of cct-s-v2-global-model in output order. The last output means unknown. */
export const MODEL_COUNTRIES: readonly string[] = (
    "AL AD AR AM AU AT AZ BH BY BE BA BR BG KH CA HR CY CZ DK EE FI FR GE DE GI GR GG HU IS ID IE IL IT " +
    "LV LI LT LU MY MT MX MD MC ME NL NZ MK NO PL PT QA RO SM RS SG SK SI ES SE CH TH TR US UA GB VN"
).split(" ");

/** International vehicle codes printed in the left blue band. */
const BAND_CODES: Readonly<Record<string, string>> = {
    A: "AT",
    AL: "AL",
    AND: "AD",
    B: "BE",
    BG: "BG",
    BIH: "BA",
    BY: "BY",
    CY: "CY",
    CZ: "CZ",
    D: "DE",
    DK: "DK",
    E: "ES",
    EST: "EE",
    F: "FR",
    FIN: "FI",
    GB: "GB",
    GR: "GR",
    H: "HU",
    HR: "HR",
    I: "IT",
    IRL: "IE",
    IS: "IS",
    L: "LU",
    LT: "LT",
    LV: "LV",
    M: "MT",
    MC: "MC",
    MD: "MD",
    MNE: "ME",
    N: "NO",
    NL: "NL",
    NMK: "MK",
    P: "PT",
    PL: "PL",
    RO: "RO",
    RSM: "SM",
    S: "SE",
    SK: "SK",
    SLO: "SI",
    SRB: "RS",
    TR: "TR",
    UA: "UA",
    UK: "GB",
};

const BAND_COUNTRIES = new Set([...Object.values(BAND_CODES), "AR", "BR", "AZ", "GE", "AM"]);
const RIGHT_BAND_COUNTRIES = ["FR", "IT", "AL"];

const SURE_COUNTRY = 0.6;
const SUPPORTED_COUNTRY = 0.3;

export interface CountryEvidence {
    text: string;
    /** Mean probability per entry of MODEL_COUNTRIES, unknown last. */
    scores: ArrayLike<number>;
    hasLeftBand: boolean;
    hasRightBand: boolean;
    /** Country read from the code in the left band. */
    bandCountry: string | null;
}

export function countryFromBandCode(code: string): string | null {
    const upper = code.toUpperCase();
    return BAND_CODES[upper] ?? BAND_CODES[upper.replace(/1/g, "I").replace(/0/g, "O")] ?? null;
}

export function isIsoCountry(value: string | null | undefined): value is string {
    return typeof value === "string" && /^[A-Z]{2}$/.test(value);
}

/** The model's leading country, or null when unknown leads. */
export function leadingCountry(scores: ArrayLike<number>): { countryCode: string | null; score: number } {
    let top = 0;
    for (let i = 1; i < scores.length; i += 1) if (scores[i]! > scores[top]!) top = i;
    return { countryCode: MODEL_COUNTRIES[top] ?? null, score: scores[top] ?? 0 };
}

export function isSureCountry(scores: ArrayLike<number>): boolean {
    const lead = leadingCountry(scores);
    return lead.countryCode !== null && lead.score >= SURE_COUNTRY;
}

/**
 * The model's country head decides. The blue bands only confirm a weaker
 * guess or narrow the fallback when the head is unsure, because reading the
 * tiny band code is far less reliable on dashcam frames.
 */
export function resolveCountry(evidence: CountryEvidence): string | null {
    const lead = leadingCountry(evidence.scores);
    if (lead.countryCode && lead.score >= SURE_COUNTRY) return lead.countryCode;

    if (evidence.bandCountry && scoreOf(evidence.scores, evidence.bandCountry) >= 0.05) return evidence.bandCountry;

    if (lead.countryCode && lead.score >= SUPPORTED_COUNTRY) {
        const fitsBand = evidence.hasLeftBand ? BAND_COUNTRIES.has(lead.countryCode) : true;
        const fitsLayout = parsePlate(evidence.text, lead.countryCode, { canCorrect: false }).isKnownLayout;
        if (fitsBand && (fitsLayout || evidence.hasLeftBand)) return lead.countryCode;
    }

    if (evidence.hasLeftBand && evidence.hasRightBand) {
        const fits = RIGHT_BAND_COUNTRIES.filter(
            (country) => parsePlate(evidence.text, country, { canCorrect: false }).isKnownLayout,
        );
        if (fits.length > 0)
            return fits.reduce((a, b) => (scoreOf(evidence.scores, b) > scoreOf(evidence.scores, a) ? b : a));
    }
    if (evidence.bandCountry && parsePlate(evidence.text, evidence.bandCountry, { canCorrect: false }).isKnownLayout) {
        return evidence.bandCountry;
    }
    return guessCountry(evidence.text, !evidence.hasLeftBand);
}

function scoreOf(scores: ArrayLike<number>, country: string): number {
    const index = MODEL_COUNTRIES.indexOf(country);
    return index < 0 ? 0 : (scores[index] ?? 0);
}
