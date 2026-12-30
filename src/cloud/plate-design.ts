/**
 * How the standard private plate of each country looks. Sizes are millimetres.
 * Where front and rear differ, the rear plate stands for the country.
 * Countries whose plates vary by state get their national size in plain colours.
 * Countries without an entry get the neutral plate.
 */

/** Physical plate paint. It depicts a real object and stays the same in both themes. */
export const PLATE_PAINT = {
    white: "#f7f7f4",
    black: "#141414",
    neutral: "#e6e7e8",
    neutralInk: "#2b2e33",
    neutralRim: "#8a8f96",
    euBlue: "#003399",
    euYellow: "#ffcc00",
    yellow: "#f6c21c",
    ukYellow: "#f7cf1d",
    red: "#d0202e",
    ruby: "#8f1d2c",
    green: "#1f8a4c",
    sky: "#2f6fc4",
    paleBlue: "#74acdf",
    chinaBlue: "#1b4fa8",
    gold: "#e0a526",
    grey: "#b9bcbf",
    silver: "#d9dbdd",
    orange: "#e8761c",
    cyan: "#1aa3c8",
    maroon: "#8a1538",
} as const;

export type PlatePaint = keyof typeof PLATE_PAINT;

/** Simplified flags and emblems drawn by plate-drawing.ts. */
export type PlateEmblem =
    | "eu"
    | "mercosur"
    | "chakra"
    | "taegeuk"
    | "flag-no"
    | "flag-ua"
    | "flag-md"
    | "flag-by"
    | "flag-is"
    | "flag-am"
    | "flag-az"
    | "flag-ge"
    | "flag-il"
    | "flag-kz"
    | "flag-ru"
    | "flag-br"
    | "flag-ar"
    | "flag-uy"
    | "flag-py"
    | "flag-pe"
    | "flag-bh"
    | "crest-ch"
    | "crest-hr"
    | "crest-sk"
    | "crest-hu"
    | "crest-rs"
    | "crest-mk"
    | "crest-me"
    | "crest-li"
    | "crest-al"
    | "crest-ad"
    | "crest-mc"
    | "crest-sm"
    | "seals-de"
    | "sticker"
    | "sticker-red"
    | "sticker-yellow"
    | "dot"
    | "ring";

export interface PlateBand {
    code?: string;
    emblem?: PlateEmblem;
    /** Absent for a band printed straight onto the plate. */
    paint?: PlatePaint;
    ink?: PlatePaint;
    width?: number;
    /** Prints the stored region code in place of `code`. */
    hasRegionCode?: boolean;
}

/** A line of small print above or below the number. */
export interface PlateLine {
    text?: string;
    /** Prints the stored region code or place. */
    region?: "code" | "place";
    /** Puts the stored region code at the right end. */
    hasRegionCodeAtEnd?: boolean;
    paint?: PlatePaint;
    ink?: PlatePaint;
    start?: PlateEmblem;
    end?: PlateEmblem;
}

export interface PlateDesign {
    width: number;
    height: number;
    ground: PlatePaint;
    ink: PlatePaint;
    rim: PlatePaint;
    /** `stripes` draws the rim only along the top and bottom edge. */
    rimStyle?: "inset" | "edge" | "stripes" | "none";
    left?: PlateBand;
    right?: PlateBand;
    /** Sits in the gap after the first group of the number. */
    mark?: PlateEmblem;
    /** Finds the first group of a number stored without separators. */
    head?: RegExp;
    /** Leads the number inside the plate. */
    before?: PlateEmblem;
    top?: PlateLine;
    bottom?: PlateLine;
    /** Moves a trailing region code into a box of its own. */
    regionBox?: { pattern: RegExp; code?: string; emblem?: PlateEmblem };
    /** Horizontal scale of the lettering; 1 is the plain plate font. */
    squeeze?: number;
}

export interface PlateInput {
    number: string;
    country: string | null;
    city?: string | null;
    regionCode?: string | null;
    regionName?: string | null;
}

const STANDARD: PlateDesign = { width: 520, height: 110, ground: "white", ink: "black", rim: "black" };

export const NEUTRAL_PLATE: PlateDesign = {
    ...STANDARD,
    ground: "neutral",
    ink: "neutralInk",
    rim: "neutralRim",
};

const YELLOW: Partial<PlateDesign> = { ground: "yellow" };
const DARK: Partial<PlateDesign> = { ground: "black", ink: "white", rim: "white" };
const MERCOSUR = { width: 400, height: 130 };
const NORTH_AMERICA: Partial<PlateDesign> = { width: 305, height: 152, top: { region: "place" } };
const TWO_LETTERS = /^[A-ZČŠŽ]{2}(?=[A-Z0-9]{4})/i;

function plate(extra: Partial<PlateDesign> = {}): PlateDesign {
    return { ...STANDARD, ...extra };
}

function band(code: string, emblem?: PlateEmblem, extra: Partial<PlateBand> = {}): PlateBand {
    return { code, emblem, paint: "euBlue", ink: "white", ...extra };
}

function eu(code: string, extra: Partial<PlateDesign> = {}): PlateDesign {
    return plate({ left: band(code, "eu"), ...extra });
}

function mercosur(text: string, flag: PlateEmblem, extra: Partial<PlateDesign> = {}): PlateDesign {
    return plate({
        ...MERCOSUR,
        top: { text, paint: "euBlue", ink: "white", start: "mercosur", end: flag },
        ...extra,
    });
}

type DesignEntry = PlateDesign | ((compact: string) => PlateDesign);

const DESIGNS: Readonly<Record<string, DesignEntry>> = {
    AD: plate({
        width: 340,
        height: 120,
        rim: "euBlue",
        left: { code: "AND", emblem: "crest-ad", ink: "euBlue", width: 56 },
        bottom: { text: "PRINCIPAT D'ANDORRA", ink: "euBlue" },
    }),
    AL: (c) =>
        plate({
            left: band("AL", "crest-al"),
            ...(/^[A-Z]{2}\d{3}[A-Z]{2}$/.test(c) ? { right: { emblem: "ring", paint: "euBlue", ink: "white" } } : {}),
        }),
    AM: plate({ left: { code: "AM", emblem: "flag-am", width: 50 } }),
    AR: (c) =>
        /^[A-Z]{3}\d{3}$/.test(c)
            ? plate({ ...MERCOSUR, ...DARK, rim: "white", top: { text: "ARGENTINA", paint: "white", ink: "sky" } })
            : mercosur("REPÚBLICA ARGENTINA", "flag-ar"),
    AT: eu("A", { height: 120, rim: "red", rimStyle: "stripes" }),
    AU: plate({ width: 372, height: 134, bottom: { region: "place" } }),
    AZ: plate({ left: { code: "AZ", emblem: "flag-az", width: 50 } }),
    BA: plate({ left: band("BIH") }),
    BE: eu("B", { ink: "ruby", rim: "ruby", rimStyle: "edge" }),
    BG: eu("BG"),
    BH: plate({
        ink: "chinaBlue",
        rim: "chinaBlue",
        before: "flag-bh",
        right: { code: "BAHRAIN", width: 110 },
    }),
    BR: (c) =>
        /^[A-Z]{3}\d{4}$/.test(c)
            ? plate({ ...MERCOSUR, ground: "grey", top: { region: "place" } })
            : mercosur("BRASIL", "flag-br"),
    BY: plate({ height: 112, left: { code: "BY", emblem: "flag-by", width: 54 } }),
    CA: plate(NORTH_AMERICA),
    CH: plate({ width: 500, before: "crest-ch", mark: "dot", head: /^[A-Z]{2}(?=\d)/i }),
    CL: plate({ width: 360, height: 130, bottom: { text: "CHILE" } }),
    CN: plate({ width: 440, height: 140, ground: "chinaBlue", ink: "white", rim: "white" }),
    CO: plate({ width: 300, height: 150, ...YELLOW, bottom: { region: "place" } }),
    CY: eu("CY"),
    CZ: eu("CZ", { mark: "sticker-red", head: /^\d[A-Z][A-Z0-9](?=\d{4,5}$)/i }),
    DE: eu("D", { mark: "seals-de" }),
    DK: eu("DK", { width: 504, height: 120, rim: "red", rimStyle: "edge" }),
    EE: eu("EST", { height: 113 }),
    ES: eu("E"),
    FI: eu("FIN", { width: 442, height: 118 }),
    FR: (c) => (/^\d/.test(c) ? plate() : eu("F", { right: { paint: "euBlue", ink: "white", hasRegionCode: true } })),
    GB: plate({ height: 111, ground: "ukYellow", rimStyle: "none", squeeze: 1.12 }),
    GE: plate({ left: band("GE", "flag-ge") }),
    GG: plate({ ...DARK, rimStyle: "none", squeeze: 1.12 }),
    GI: plate({ ground: "ukYellow", rimStyle: "none", left: band("GBZ"), squeeze: 1.12 }),
    GR: eu("GR"),
    HK: plate({ ground: "ukYellow", rimStyle: "none", squeeze: 1.12 }),
    HR: eu("HR", { mark: "crest-hr", head: TWO_LETTERS }),
    HU: (c) => eu("H", /^[A-Z]{4}\d{3}$/.test(c) ? { mark: "crest-hu", head: TWO_LETTERS } : {}),
    ID: plate({ width: 430, height: 135 }),
    IE: eu("IRL", { rimStyle: "none" }),
    IL: plate({ ...YELLOW, left: band("IL", "flag-il") }),
    IN: plate({ width: 500, height: 120, left: { code: "IND", emblem: "chakra", ink: "chinaBlue", width: 50 } }),
    IS: plate({
        ink: "sky",
        rimStyle: "none",
        left: { code: "IS", emblem: "flag-is", ink: "black" },
        mark: "sticker-yellow",
        head: /^[A-Z]{2}(?=[A-Z0-9]{3}$)/i,
    }),
    IT: eu("I", { right: { emblem: "ring", paint: "euBlue", ink: "white", hasRegionCode: true } }),
    KH: plate({
        width: 340,
        height: 175,
        ink: "chinaBlue",
        rim: "chinaBlue",
        bottom: { region: "code", ink: "red" },
    }),
    KR: plate({ left: band("KOR", "taegeuk") }),
    KZ: plate({
        left: { code: "KZ", emblem: "flag-kz", width: 50 },
        regionBox: { pattern: /^(\d{3}\s*[A-Z]{2,3})\s*(\d{2})$/i },
    }),
    LI: plate({ width: 500, ...DARK, rimStyle: "none", mark: "crest-li", head: /^FL(?=\d)/i }),
    LT: eu("LT"),
    LU: eu("L", YELLOW),
    LV: eu("LV"),
    MC: plate({
        width: 340,
        ink: "sky",
        rim: "sky",
        left: { code: "MC", emblem: "crest-mc", width: 50 },
        bottom: { text: "PRINCIPAUTE DE MONACO" },
    }),
    MD: plate({ left: band("MD", "flag-md", { width: 60 }), mark: "sticker", head: /^[A-Z]{3}(?=\d{3}$)/i }),
    ME: plate({ left: band("MNE"), mark: "crest-me", head: TWO_LETTERS }),
    MK: plate({ left: band("NMK"), mark: "crest-mk", head: TWO_LETTERS }),
    MT: eu("M", { mark: "sticker", head: /^[A-Z]{3}(?=\d{3}$)/i }),
    MX: plate({ ...NORTH_AMERICA, bottom: { text: "MÉXICO" } }),
    MY: plate({ ...DARK, rimStyle: "none" }),
    NL: eu("NL", { ...YELLOW, squeeze: 1.05 }),
    NO: plate({ left: band("N", "flag-no") }),
    NZ: plate({ width: 360, height: 124 }),
    PE: plate({ width: 300, height: 150, top: { text: "PERU", start: "flag-pe" } }),
    PL: eu("PL", {
        height: 114,
        mark: "sticker",
        head: /^(?:[A-Z]{2,3}(?=\d[A-Z0-9]{3,4}$)|[A-Z]\d(?=[A-Z][A-Z0-9]{2,4}$))/i,
    }),
    PT: (c) => eu("P", /^[A-Z]{2}\d{2}[A-Z]{2}$/.test(c) ? {} : { right: { paint: "yellow", ink: "black" } }),
    PY: mercosur("PARAGUAY", "flag-py"),
    QA: plate({ left: { code: "QATAR", paint: "maroon", ink: "white", width: 90 } }),
    RO: eu("RO"),
    RS: plate({ left: band("SRB"), mark: "crest-rs", head: TWO_LETTERS }),
    RU: plate({
        regionBox: {
            pattern: /^([A-ZА-Я]\s*\d{3}\s*[A-ZА-Я]{2})\s*(\d{2,3})$/i,
            code: "RUS",
            emblem: "flag-ru",
        },
    }),
    SE: eu("S"),
    SG: plate({ ...DARK, ink: "silver", rimStyle: "none", squeeze: 1.12 }),
    SI: eu("SLO", { height: 120, rim: "green", rimStyle: "edge" }),
    SK: eu("SK", { mark: "crest-sk", head: TWO_LETTERS }),
    SM: plate({
        width: 390,
        height: 120,
        ink: "sky",
        rim: "sky",
        left: { emblem: "crest-sm", width: 70 },
    }),
    TH: (c) =>
        /^\d{6}$/.test(c)
            ? plate({
                  width: 440,
                  height: 220,
                  top: { text: "THAILAND", hasRegionCodeAtEnd: true },
                  bottom: { region: "place" },
              })
            : plate({ width: 340, height: 150, bottom: { region: "place" } }),
    TR: plate({ left: band("TR") }),
    UA: plate({ height: 112, left: band("UA", "flag-ua") }),
    US: plate(NORTH_AMERICA),
    UY: mercosur("URUGUAY", "flag-uy"),
    VN: plate({ width: 470 }),
};

/** The ISO code the design follows, or null when the country has no known design. */
export function plateDesignCountry(input: PlateInput): string | null {
    const code = input.country?.trim().toUpperCase();
    return code && Object.hasOwn(DESIGNS, code) ? code : null;
}

export function plateDesign(input: PlateInput): PlateDesign {
    const country = plateDesignCountry(input);
    if (!country) return NEUTRAL_PLATE;
    const entry = DESIGNS[country]!;
    return typeof entry === "function" ? entry(input.number.toUpperCase().replace(/[^A-Z0-9]/g, "")) : entry;
}

export function plateLineText(line: PlateLine | undefined, input: PlateInput): string {
    if (!line) return "";
    if (line.text) return line.text;
    const text = line.region === "code" ? input.regionCode : (input.regionName ?? input.city);
    return text?.trim().toUpperCase() ?? "";
}

/** Advance widths of Barlow Semi Condensed 600 in hundredths of an em, for A–Z then 0–9. */
const ADVANCES = [
    55, 54, 53, 54, 51, 49, 54, 56, 24, 51, 55, 49, 63, 59, 54, 53, 52, 54, 51, 52, 56, 54, 77, 54, 53, 48, 51, 31, 49,
    48, 52, 48, 48, 44, 48, 48,
];
const CAP_HEIGHT = 0.71;
/** Fallback glyphs for these scripts stand taller than Latin capitals. */
const IDEOGRAPHIC = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const IDEOGRAPHIC_HEIGHT = 0.8;
const DEFAULT_SQUEEZE = 0.96;
const MIN_SQUEEZE = 0.78;

/** Natural width of `text` in em. */
export function textAdvance(text: string): number {
    let sum = 0;
    for (const char of text) {
        const base = char.normalize("NFD")[0]!.toUpperCase();
        const code = base.codePointAt(0)!;
        if (code >= 65 && code <= 90) sum += ADVANCES[code - 65]! / 100;
        else if (code >= 48 && code <= 57) sum += ADVANCES[code - 48 + 26]! / 100;
        else if (/\s/.test(char)) sum += 0.3;
        else if (char === "-") sum += 0.38;
        else if (char === "." || char === "·" || char === "'") sum += 0.24;
        else if (/\p{M}/u.test(char)) continue;
        else sum += IDEOGRAPHIC.test(char) ? 1 : 0.62;
    }
    return sum;
}

export interface FittedText {
    fontSize: number;
    /** Drawn width, which the renderer enforces. */
    width: number;
    /** Distance from the vertical centre of the capitals to the baseline. */
    baseline: number;
}

/** Fits one line of capitals into a box, squeezing first and shrinking only after that. */
export function fitText(text: string, capHeight: number, maxWidth: number, squeeze = DEFAULT_SQUEEZE): FittedText {
    const advance = Math.max(textAdvance(text), 0.1);
    const glyphHeight = IDEOGRAPHIC.test(text) ? IDEOGRAPHIC_HEIGHT : CAP_HEIGHT;
    let fontSize = capHeight / glyphHeight;
    let width = advance * fontSize * squeeze;
    if (width > maxWidth) {
        width = maxWidth;
        fontSize = Math.min(fontSize, maxWidth / (advance * Math.min(squeeze, MIN_SQUEEZE)));
    }
    return { fontSize, width, baseline: (fontSize * glyphHeight) / 2 };
}

export interface SplitNumber {
    head: string;
    gap: string;
    tail: string;
}

/** Splits off the first group of a number, keeping the separator that follows it. */
export function splitFirstGroup(number: string, design: PlateDesign, regionCode?: string | null): SplitNumber | null {
    const match = /^([^\s-]{1,4})(\s+|\s*-\s*)(\S.*)$/.exec(number);
    if (match) return { head: match[1]!, gap: match[2]!, tail: match[3]! };
    if (/[\s-]/.test(number)) return null;
    const code = regionCode?.toUpperCase();
    const guessed = design.head?.exec(number)?.[0];
    const isPrefixed = code && code.length <= 4 && number.length > code.length && number.toUpperCase().startsWith(code);
    // A one-letter code can name only the wider region inside a longer prefix.
    const head = isPrefixed && code.length >= (guessed?.length ?? 0) ? number.slice(0, code.length) : guessed;
    return head ? { head, gap: "", tail: number.slice(head.length) } : null;
}

/** Breaks an overlong number near its middle, preferring a space. */
export function splitInHalf(number: string): SplitNumber {
    const chars = [...number];
    const middle = Math.floor(chars.length / 2);
    for (let offset = 0; offset <= middle / 2; offset += 1) {
        for (const at of [middle - offset, middle + offset]) {
            if (chars[at] === " ") {
                return { head: chars.slice(0, at).join(""), gap: " ", tail: chars.slice(at + 1).join("") };
            }
        }
    }
    return { head: chars.slice(0, middle).join(""), gap: "", tail: chars.slice(middle).join("") };
}

/** Share of the standard plate width a design takes on screen; short plates grow taller. */
export function plateScreenScale(design: PlateDesign): number {
    return Math.min(1, (design.width / STANDARD.width) ** 0.65);
}
