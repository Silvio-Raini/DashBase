import { COUNTRY_LAYOUTS, type InscriptionPlace, type PlateLayout } from "./layouts.js";
import {
    type CountryRegions,
    findRegion,
    foldRegionCode,
    loadCountryRegions,
    type PlateRegion,
    type RegionCodeType,
} from "./regions/lookup.js";
import { plateDistance } from "./vote.js";

export interface ParsedPlate {
    /** Formatted plate. */
    plate: string;
    /** The plate without separators, after corrections. */
    compact: string;
    region: PlateRegion | null;
    /** True when a layout of the country fits. */
    isKnownLayout: boolean;
    corrections: number;
}

export interface ParseOptions {
    /** False keeps the owner's characters as typed. */
    canCorrect?: boolean;
    /** Length of the leading region code measured in the image. */
    prefixLength?: number | null;
}

const TO_LETTER: Readonly<Record<string, string>> = { "0": "O", "1": "I", "8": "B", "5": "S" };
const TO_DIGIT: Readonly<Record<string, string>> = { O: "0", I: "1", B: "8", S: "5" };
const MAX_CORRECTIONS = 2;
const MIN_LENGTH = 4;
const MAX_LENGTH = 12;

type SlotKind = "letter" | "digit" | "any" | "oneOf" | "region";

interface Slot {
    kind: SlotKind;
    chars: string;
    min: number;
    max: number;
    /** Separator written before this slot. */
    before: string;
}

interface Candidate {
    plate: string;
    /** Characters of the compact text the region code covers. */
    codeLength: number;
    compact: string;
    region: PlateRegion | null;
    corrections: number;
    order: number;
}

interface SplitHint {
    spacedPrefix: string | null;
    prefixLength: number | null;
}

const compiled = new Map<string, Slot[]>();

/** Keeps letters and digits; empty when the text is not a plate candidate. */
export function compactPlateText(raw: string): string {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function isPlausiblePlate(compact: string): boolean {
    return compact.length >= MIN_LENGTH && compact.length <= MAX_LENGTH;
}

/**
 * Formats a plate by its country's layouts and finds the region it encodes.
 * Look-alike characters change only when the text fits no layout as read and
 * the change hits a valid region code.
 */
export function parsePlate(raw: string, countryCode: string | null, options: ParseOptions = {}): ParsedPlate {
    const text = spacedText(raw);
    const compact = text.replace(/ /g, "");
    const layouts = countryCode ? COUNTRY_LAYOUTS[countryCode] : undefined;
    const unknown: ParsedPlate = { plate: compact, compact, region: null, isKnownLayout: false, corrections: 0 };
    if (!layouts || !compact) return unknown;
    const index = layouts.regional.length > 0 ? loadCountryRegions(countryCode) : null;
    const hint: SplitHint = {
        spacedPrefix: text.includes(" ") ? text.slice(0, text.indexOf(" ")) : null,
        prefixLength: options.prefixLength ?? null,
    };

    const exact = index ? bestCandidate(matchRegional(compact, layouts.regional, index, 0), hint) : null;
    if (exact) return parsed(exact);
    for (const pattern of layouts.plain) {
        const [match] = matchLayout(compact, { pattern }, null, 0, 0);
        if (match) return parsed(match);
    }
    if (index && options.canCorrect !== false) {
        const corrected = bestCandidate(matchRegional(compact, layouts.regional, index, MAX_CORRECTIONS), hint);
        if (corrected) return parsed(corrected);
    }
    return unknown;
}

/** Lengths a leading region code may have when the text alone leaves the split open. */
export function ambiguousPrefixLengths(raw: string, countryCode: string | null): number[] {
    const layouts = countryCode ? COUNTRY_LAYOUTS[countryCode] : undefined;
    if (!layouts?.hasSealGap) return [];
    const index = loadCountryRegions(countryCode);
    if (!index) return [];
    const compact = compactPlateText(raw);
    let candidates = matchRegional(compact, layouts.regional, index, 0);
    if (candidates.length === 0) candidates = matchRegional(compact, layouts.regional, index, MAX_CORRECTIONS);
    const fewest = Math.min(...candidates.map((candidate) => candidate.corrections));
    const lengths = new Set(
        candidates.filter((candidate) => candidate.corrections === fewest).map((candidate) => candidate.codeLength),
    );
    return lengths.size > 1 ? [...lengths].sort((a, b) => a - b) : [];
}

/** Finds the region printed in the right blue band. */
export function parseBandRegion(raw: string, countryCode: string | null): PlateRegion | null {
    if (!countryCode || !COUNTRY_LAYOUTS[countryCode]?.hasBandRegion) return null;
    const index = loadCountryRegions(countryCode);
    const compact = compactPlateText(raw);
    if (!index || !compact) return null;
    const exact = findRegion(index, compact, "blue_band_right");
    if (exact) return exact;
    const layout: PlateLayout = { pattern: "R", position: "blue_band_right" };
    return (
        bestCandidate(matchLayout(compact, layout, index, 1, 0), { spacedPrefix: null, prefixLength: null })?.region ??
        null
    );
}

export function hasBandRegion(countryCode: string | null): boolean {
    return Boolean(countryCode && COUNTRY_LAYOUTS[countryCode]?.hasBandRegion);
}

export function inscriptionPlace(countryCode: string | null): InscriptionPlace | null {
    return (countryCode && COUNTRY_LAYOUTS[countryCode]?.inscription) || null;
}

/**
 * Finds the region named in an inscription. Names forgive one misread letter
 * per six, as long as a single name is closest.
 */
export function parseInscription(raw: string, countryCode: string | null): PlateRegion | null {
    const place = inscriptionPlace(countryCode);
    const index = place ? loadCountryRegions(countryCode) : null;
    const compact = compactPlateText(raw);
    if (!index || !compact) return null;
    if (place === "top-right") return /^\d{2,3}$/.test(compact) ? findRegion(index, compact, "embedded") : null;
    let best: PlateRegion | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    let isTie = false;
    for (const region of index.regions) {
        const name = compactPlateText(region.code);
        const distance = plateDistance(compact, name);
        if (distance > Math.floor(name.length / 6) || distance > bestDistance) continue;
        isTie = distance === bestDistance;
        best = region;
        bestDistance = distance;
    }
    return isTie ? null : best;
}

/** Whether a stored code was read beside the plate text. */
export function isOutsidePlateText(code: string, countryCode: string | null): boolean {
    return (parseBandRegion(code, countryCode) ?? parseInscription(code, countryCode))?.code === code;
}

/**
 * Country from the text alone, for plates the model assigns to no country.
 * Only distinctive layouts count.
 */
export function guessCountry(raw: string, canBeSwiss: boolean): string | null {
    const compact = compactPlateText(raw);
    const fits = (country: string) => {
        const result = parsePlate(compact, country, { canCorrect: false });
        return result.isKnownLayout;
    };
    if (/^[A-Z]{2}(?:0[2-9]|[1-2]\d|[5-7]\d)[A-Z]{3}$/.test(compact) && fits("GB")) return "GB";
    if (/^[1-9]\d{3}[BCDFGHJKLMNPRSTVWXYZ]{3}$/.test(compact)) return "ES";
    if (/^[A-Z]{2,5}[1-9]\d{0,3}[EH]?$/.test(compact) && fits("DE")) return "DE";
    if (canBeSwiss && /^[A-Z]{2}[1-9]\d{3,5}$/.test(compact) && fits("CH")) return "CH";
    return null;
}

function parsed(candidate: Candidate): ParsedPlate {
    return {
        plate: candidate.plate,
        compact: candidate.compact,
        region: candidate.region,
        isKnownLayout: true,
        corrections: candidate.corrections,
    };
}

/** Upper-case letters and digits in groups; keeps diacritics an owner typed. */
function spacedText(raw: string): string {
    return raw
        .toUpperCase()
        .normalize("NFC")
        .replace(/[^A-Z0-9\u00C0-\u024F]+/g, " ")
        .trim();
}

function matchRegional(
    compact: string,
    layouts: readonly PlateLayout[],
    index: CountryRegions,
    budget: number,
): Candidate[] {
    return layouts.flatMap((layout, order) =>
        budget > 0 && layout.isExactOnly ? [] : matchLayout(compact, layout, index, budget, order),
    );
}

function bestCandidate(candidates: readonly Candidate[], hint: SplitHint): Candidate | null {
    let best: Candidate | null = null;
    let bestRank: number[] = [];
    for (const candidate of candidates) {
        const rank = rankOf(candidate, hint);
        if (!best || isBefore(rank, bestRank)) {
            best = candidate;
            bestRank = rank;
        }
    }
    return best;
}

function rankOf(candidate: Candidate, hint: SplitHint): number[] {
    const code = candidate.region?.code ?? "";
    const followsSpacing = hint.spacedPrefix !== null && foldRegionCode(code) === foldRegionCode(hint.spacedPrefix);
    // Without a measured split, one-letter German codes win because they
    // belong to the largest cities.
    const lengthRank = candidate.region?.countryCode === "DE" && code.length === 1 ? 0 : 10 - code.length;
    return [
        followsSpacing ? 0 : 1,
        candidate.corrections,
        candidate.codeLength === hint.prefixLength ? 0 : 1,
        candidate.order,
        candidate.region?.isActive ? 0 : 1,
        lengthRank,
    ];
}

function isBefore(a: readonly number[], b: readonly number[]): boolean {
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return a[i]! < b[i]!;
    }
    return false;
}

function matchLayout(
    compact: string,
    layout: PlateLayout,
    index: CountryRegions | null,
    budget: number,
    order: number,
): Candidate[] {
    if (layout.maxLength && compact.length > layout.maxLength) return [];
    const slots = compile(layout.pattern);
    const out: Candidate[] = [];

    const walk = (
        slotIndex: number,
        at: number,
        plate: string,
        used: number,
        region: PlateRegion | null,
        codeLength: number,
    ) => {
        if (slotIndex === slots.length) {
            if (at !== compact.length) return;
            out.push({ plate, codeLength, compact: plate.replace(/[ -]/g, ""), region, corrections: used, order });
            return;
        }
        const slot = slots[slotIndex]!;
        const lead = plate && slot.before ? plate + slot.before : plate;
        if (slot.kind === "region") {
            if (!index) return;
            const [min, max] = layout.codeLength ?? [1, 4];
            for (let length = min; length <= max && at + length <= compact.length; length += 1) {
                const piece = compact.slice(at, at + length);
                for (const hit of regionHits(index, piece, layout, budget - used)) {
                    walk(slotIndex + 1, at + length, lead + hit.region.code, used + hit.cost, hit.region, length);
                }
            }
            return;
        }
        let text = "";
        let cost = used;
        for (let count = 0; count <= slot.max; count += 1) {
            if (count >= slot.min)
                walk(slotIndex + 1, at + count, count > 0 ? lead + text : plate, cost, region, codeLength);
            if (count === slot.max || at + count >= compact.length) break;
            const fitted = fitChar(compact[at + count]!, slot);
            if (!fitted) break;
            cost += fitted.cost;
            if (cost > budget) break;
            text += fitted.char;
        }
    };
    walk(0, 0, "", 0, null, 0);
    return out;
}

function regionHits(
    index: CountryRegions,
    piece: string,
    layout: PlateLayout,
    budget: number,
): { region: PlateRegion; cost: number }[] {
    const exact = findRegion(index, piece, layout.position, layout.series);
    if (exact) return [{ region: exact, cost: 0 }];
    if (budget <= 0) return [];
    const hits: { region: PlateRegion; cost: number }[] = [];
    for (const [variant, cost] of variants(piece, budget)) {
        const region = findRegion(index, variant, layout.position, layout.series);
        if (region && fitsCodeType(variant, region.codeType)) hits.push({ region, cost });
    }
    return hits;
}

function fitsCodeType(code: string, type: RegionCodeType): boolean {
    if (type === "letters") return /^[A-Z]+$/.test(code);
    if (type === "numbers") return /^\d+$/.test(code);
    return true;
}

function variants(piece: string, budget: number): Map<string, number> {
    let current = new Map([[piece, 0]]);
    for (let i = 0; i < piece.length; i += 1) {
        const swap = TO_LETTER[piece[i]!] ?? TO_DIGIT[piece[i]!];
        if (!swap) continue;
        const next = new Map(current);
        for (const [text, cost] of current) {
            if (cost < budget) next.set(text.slice(0, i) + swap + text.slice(i + 1), cost + 1);
        }
        current = next;
    }
    current.delete(piece);
    return current;
}

function fitChar(char: string, slot: Slot): { char: string; cost: number } | null {
    if (accepts(char, slot)) return { char, cost: 0 };
    const swap = TO_LETTER[char] ?? TO_DIGIT[char];
    return swap && accepts(swap, slot) ? { char: swap, cost: 1 } : null;
}

function accepts(char: string, slot: Slot): boolean {
    const isLetter = char >= "A" && char <= "Z";
    const isDigit = char >= "0" && char <= "9";
    switch (slot.kind) {
        case "letter":
            return isLetter;
        case "digit":
            return isDigit;
        case "any":
            return isLetter || isDigit;
        default:
            return slot.chars.includes(char);
    }
}

function compile(pattern: string): Slot[] {
    const known = compiled.get(pattern);
    if (known) return known;
    const slots: Slot[] = [];
    let before = "";
    for (const token of pattern.matchAll(/([ -])|([RA9*]|\[[A-Z0-9]+\])(\?|\{(\d),(\d)\})?/g)) {
        if (token[1]) {
            before = token[1];
            continue;
        }
        const symbol = token[2]!;
        const kind: SlotKind =
            symbol === "R"
                ? "region"
                : symbol === "A"
                  ? "letter"
                  : symbol === "9"
                    ? "digit"
                    : symbol === "*"
                      ? "any"
                      : "oneOf";
        const min = token[3] === "?" ? 0 : token[4] ? Number(token[4]) : 1;
        const max = token[5] ? Number(token[5]) : 1;
        slots.push({ kind, chars: kind === "oneOf" ? symbol.slice(1, -1) : "", min, max, before });
        before = "";
    }
    compiled.set(pattern, slots);
    return slots;
}
