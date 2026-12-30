import type { TextLine } from "./recognize.js";

/** One coordinate as printed in the overlay. */
export interface Axis {
    axis: "lat" | "lon";
    value: number;
    /** Notation and printed precision; an overlay keeps it for the whole recording. */
    shape: string;
    /** Size of the last printed digit in degrees. */
    stepDeg: number;
    /** Range in the text of the line. */
    start: number;
    end: number;
}

export interface Fix {
    lat: number;
    lon: number;
    shape: string;
    stepDeg: number;
    start: number;
    end: number;
}

/** A character the position depends on may not be a coin toss. */
const MIN_CHAR_CONFIDENCE = 0.5;
const MIN_MEAN_CONFIDENCE = 0.8;
const MAX_SEPARATOR = 4;

const LOOKALIKES: Record<string, string> = {
    º: "°",
    "′": "'",
    "’": "'",
    "‘": "'",
    "´": "'",
    "″": '"',
    "”": '"',
    "“": '"',
    "∶": ":",
    "−": "-",
    "‐": "-",
    "‑": "-",
    "‒": "-",
    "—": "-",
    "∕": "/",
    Ν: "N",
    Ε: "E",
};

/** Same length as the input, so indices still match its confidences. */
function normalize(text: string): string {
    let out = "";
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i]!;
        const mapped = LOOKALIKES[char] ?? char.toUpperCase();
        out += mapped.length === 1 ? mapped : char;
    }
    return out;
}

interface Value {
    value: number;
    shape: string;
    stepDeg: number;
}

// The minute mark of a DMS value is sometimes read as a second degree sign.
const DMS = String.raw`(\d{1,3})° ?(\d{1,2})['°] ?(\d{1,2}(?:\.\d{1,3})?)`;
const DDM = String.raw`(\d{1,3})° ?(\d{1,2}\.\d{2,5})`;
const DD = String.raw`(\d{1,3}\.\d{3,8})`;
const VALUE = `(?:${DMS}(?:"|'')?|${DDM}['°]?|${DD}°?)`;

function degreesOf(groups: (string | undefined)[]): Value | null {
    const [dmsD, dmsM, dmsS, ddmD, ddmM, dd] = groups;
    if (dmsD !== undefined && dmsM !== undefined && dmsS !== undefined) {
        const minutes = Number(dmsM);
        const seconds = Number(dmsS);
        if (minutes >= 60 || seconds >= 60) return null;
        const digits = fractionDigits(dmsS);
        return {
            value: Number(dmsD) + minutes / 60 + seconds / 3600,
            shape: `dms${digits}`,
            stepDeg: 10 ** -digits / 3600,
        };
    }
    if (ddmD !== undefined && ddmM !== undefined) {
        const minutes = Number(ddmM);
        if (minutes >= 60) return null;
        const digits = fractionDigits(ddmM);
        return { value: Number(ddmD) + minutes / 60, shape: `ddm${digits}`, stepDeg: 10 ** -digits / 60 };
    }
    if (dd !== undefined) {
        const digits = fractionDigits(dd);
        return { value: Number(dd), shape: `dd${digits}`, stepDeg: 10 ** -digits };
    }
    return null;
}

function fractionDigits(text: string): number {
    const dot = text.indexOf(".");
    return dot < 0 ? 0 : text.length - dot - 1;
}

const PREFIXED = new RegExp(`(?<![A-Z])([NSEW])(?: ?: ?| ?)${VALUE}`, "g");
const SUFFIXED = new RegExp(String.raw`(?<![\d.:-])${VALUE} ?([NSEW])(?![A-Z:])`, "g");
const LABELED = new RegExp(
    String.raw`(?<![A-Z])(LAT(?:ITUDE)?|LON(?:G(?:ITUDE)?)?|LNG)\.? ?[:=]? ?(?:([NSEW]) ?:? ?)?(-)?${VALUE}(?: ?([NSEW])(?![A-Z]))?`,
    "g",
);
// Garmin prints signed degrees without a hemisphere, always in this layout.
const GARMIN =
    /GARMIN.{0,3}?\d{2,4}[/.-]\d{1,2}[/.-]\d{2,4} \d{1,2}:\d{2}:\d{2}(?: ?[AP]M)? (-?\d{1,2}\.\d{5}) (-?\d{1,3}\.\d{5})(?= \d{1,3} ?(?:MPH|KPH|KM\/H))/;

function isSure(line: TextLine, start: number, end: number): boolean {
    let sum = 0;
    let count = 0;
    for (let i = start; i < end; i += 1) {
        if (!/[0-9A-Za-zΝΕ-]/.test(line.text[i]!) && LOOKALIKES[line.text[i]!] !== "-") continue;
        const p = line.confidence[i] ?? 0;
        if (p < MIN_CHAR_CONFIDENCE) return false;
        sum += p;
        count += 1;
    }
    return count > 0 && sum / count >= MIN_MEAN_CONFIDENCE;
}

function axisOf(hemisphere: string): "lat" | "lon" {
    return hemisphere === "N" || hemisphere === "S" ? "lat" : "lon";
}

function signed(value: number, hemisphere: string | undefined): number {
    return hemisphere === "S" || hemisphere === "W" ? -value : value;
}

function inRange(axis: "lat" | "lon", value: number): boolean {
    return Number.isFinite(value) && Math.abs(value) <= (axis === "lat" ? 90 : 180);
}

/** A value that runs on into more characters was cut short or misread. */
function endsCleanly(text: string, end: number): boolean {
    const rest = text.slice(end);
    if (/^[NSEW] ?:? ?\d/.test(rest)) return true;
    if (/^[0-9A-Z.'":-]/.test(rest)) return false;
    // "52.52 08" is one number with a lost digit.
    if (/^ \d+(?![\d.:/]| ?(?:KM|KPH|MPH))/.test(rest) && !/^ \d{1,4}[/.-]\d/.test(rest)) return false;
    return true;
}

/** Every coordinate printed on the line that carries its own hemisphere or label. */
export function parseAxes(line: TextLine): Axis[] {
    const text = normalize(line.text);
    const axes: Axis[] = [];
    const add = (axis: "lat" | "lon", value: number, parsed: Value, style: string, start: number, end: number) => {
        if (!inRange(axis, value) || !isSure(line, start, end)) return;
        axes.push({ axis, value, shape: `${style}:${parsed.shape}`, stepDeg: parsed.stepDeg, start, end });
    };

    const labeled: [number, number][] = [];
    for (const match of text.matchAll(LABELED)) {
        const start = match.index;
        const end = start + match[0].length;
        labeled.push([start, end]);
        const axis = match[1]!.startsWith("LA") ? "lat" : "lon";
        const before = match[2];
        const minus = match[3];
        const after = match[10];
        const parsed = degreesOf(match.slice(4, 10));
        if (!parsed) continue;
        const signs = [before, minus, after].filter((sign) => sign !== undefined);
        if (signs.length > 1) continue;
        const hemisphere = before ?? after;
        if (hemisphere && axisOf(hemisphere) !== axis) continue;
        if (!after && !endsCleanly(text, end)) continue;
        add(axis, minus ? -parsed.value : signed(parsed.value, hemisphere), parsed, "label", start, end);
    }
    const isFree = (start: number, end: number) => !labeled.some(([a, b]) => start < b && end > a);

    for (const match of text.matchAll(PREFIXED)) {
        const start = match.index;
        const end = start + match[0].length;
        if (!isFree(start, end) || !endsCleanly(text, end)) continue;
        const parsed = degreesOf(match.slice(2, 8));
        if (parsed) add(axisOf(match[1]!), signed(parsed.value, match[1]), parsed, "prefix", start, end);
    }
    for (const match of text.matchAll(SUFFIXED)) {
        const start = match.index;
        const end = start + match[0].length;
        if (!isFree(start, end)) continue;
        const parsed = degreesOf(match.slice(1, 7));
        if (parsed) add(axisOf(match[7]!), signed(parsed.value, match[7]), parsed, "suffix", start, end);
    }
    return axes;
}

/** Joins a latitude and a longitude printed in the same notation. */
export function pairAxes(first: Axis, second: Axis): Fix | null {
    if (first.axis === second.axis || first.shape !== second.shape) return null;
    const lat = first.axis === "lat" ? first.value : second.value;
    const lon = first.axis === "lon" ? first.value : second.value;
    // Cameras print zeros while they have no fix.
    if (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6) return null;
    return {
        lat,
        lon,
        shape: `${first.shape}:${first.axis}`,
        stepDeg: first.stepDeg,
        start: Math.min(first.start, second.start),
        end: Math.max(first.end, second.end),
    };
}

/** The one position printed on the line; null when there is none or more than one. */
export function parseFix(line: TextLine): Fix | null {
    const text = normalize(line.text);
    const garmin = GARMIN.exec(text);
    if (garmin) {
        const start = garmin.index;
        const end = start + garmin[0].length;
        const lat = Number(garmin[1]);
        const lon = Number(garmin[2]);
        const valuesAt = end - garmin[1]!.length - garmin[2]!.length - 1;
        if (!inRange("lat", lat) || !inRange("lon", lon) || (lat === 0 && lon === 0)) return null;
        if (!isSure(line, valuesAt, end)) return null;
        return { lat, lon, shape: "garmin", stepDeg: 1e-5, start, end };
    }
    const axes = parseAxes(line);
    const fixes: Fix[] = [];
    for (const first of axes) {
        for (const second of axes) {
            if (second.start < first.end) continue;
            const between = text.slice(first.end, second.start);
            if (between.length > MAX_SEPARATOR || !/^[ ,;/|]*$/.test(between)) continue;
            const fix = pairAxes(first, second);
            if (fix) fixes.push(fix);
        }
    }
    return fixes.length === 1 ? fixes[0]! : null;
}

const SPEED = /(?<![\d.:A-Z])(\d{1,3}(?:\.\d)?) ?(KM\/H|KMH|KPH|MPH)(?![A-Z])/g;

/** The one speed printed on the line, in meters per second. */
export function parseSpeed(line: TextLine): number | null {
    const matches = [...normalize(line.text).matchAll(SPEED)];
    if (matches.length !== 1) return null;
    const match = matches[0]!;
    if (!isSure(line, match.index, match.index + match[0].length)) return null;
    const value = Number(match[1]);
    const mps = match[2] === "MPH" ? value * 0.44704 : value / 3.6;
    return mps <= 100 ? mps : null;
}
