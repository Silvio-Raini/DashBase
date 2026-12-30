import { AT_DISTRICTS, CH_CANTONS, DE_DISTRICTS } from "./districts.js";

export interface ParsedPlate {
    number: string;
    compact: string;
    country: string | null;
    city: string | null;
}

/** Keeps letters and digits; empty when the OCR line is not a plate candidate. */
export function compactPlateText(raw: string): string {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Reads country and, when the format encodes one, the city or district.
 * Unknown formats still keep the compact number.
 */
export function parsePlateText(raw: string): ParsedPlate | null {
    const compact = compactPlateText(raw);
    if (compact.length < 4 || compact.length > 12) return null;
    return (
        parseGermanSpaced(raw, compact) ??
        parseGerman(compact) ??
        parseSwiss(compact) ??
        parseAustrian(compact) ??
        fallback(compact, raw)
    );
}

function parseGermanSpaced(raw: string, compact: string): ParsedPlate | null {
    const parts = raw
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
    if (parts.length < 3) return null;
    const district = parts[0]!;
    const letters = parts[1]!;
    const tail = parts.slice(2).join("");
    const city = DE_DISTRICTS[district];
    if (!city || !/^[A-Z]{1,2}$/.test(letters) || !/^\d{1,4}[HE]?$/.test(tail)) return null;
    return { number: `${district} ${letters} ${tail}`, compact, country: "DE", city };
}

function parseGerman(compact: string): ParsedPlate | null {
    const candidates: ParsedPlate[] = [];
    for (let size = Math.min(3, compact.length - 2); size >= 1; size -= 1) {
        const district = compact.slice(0, size);
        const city = DE_DISTRICTS[district];
        if (!city) continue;
        const rest = compact.slice(size);
        const match = rest.match(/^([A-Z]{1,2})(\d{1,4})([HE])?$/);
        if (!match) continue;
        const letters = match[1]!;
        const digits = match[2]!;
        const suffix = match[3] ?? "";
        candidates.push({
            number: `${district} ${letters} ${digits}${suffix}`,
            compact,
            country: "DE",
            city,
        });
    }
    return candidates.find((candidate) => candidate.number.startsWith(`${compact[0]} `)) ?? candidates[0] ?? null;
}

function parseSwiss(compact: string): ParsedPlate | null {
    const canton = compact.slice(0, 2);
    const city = CH_CANTONS[canton];
    if (!city) return null;
    const rest = compact.slice(2);
    if (!/^\d{1,6}$/.test(rest)) return null;
    return { number: `${canton} ${rest}`, compact, country: "CH", city };
}

function parseAustrian(compact: string): ParsedPlate | null {
    for (let size = Math.min(2, compact.length - 2); size >= 1; size -= 1) {
        const district = compact.slice(0, size);
        const city = AT_DISTRICTS[district];
        if (!city) continue;
        const rest = compact.slice(size);
        if (!/^[A-Z0-9]{2,7}$/.test(rest) || !/\d/.test(rest)) continue;
        return { number: `${district} ${rest}`, compact, country: "AT", city };
    }
    return null;
}

function fallback(compact: string, raw: string): ParsedPlate {
    const spaced = raw
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, " ")
        .trim();
    return {
        number: spaced || compact,
        compact,
        country: guessCountry(compact),
        city: null,
    };
}

/** Country only when the compact form is distinctive enough on its own. */
function guessCountry(compact: string): string | null {
    if (/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(compact)) return "GB";
    if (/^[A-Z]{2}\d{3}[A-Z]{2}$/.test(compact)) return "FR";
    if (/^\d{4}[A-Z]{3}$/.test(compact)) return "ES";
    return null;
}
