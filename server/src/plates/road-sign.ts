import { type CasedText, readCasedText } from "./band-ocr.js";
import { cropImage, type RgbImage } from "./image.js";
import { plateDistance } from "./vote.js";

/**
 * Lower-case letters whose shape differs from their capital. The others
 * (c, o, s, v, w, x, z and the like) are often read on capital plate text.
 */
const DISTINCT_LOWER = "abdefghmnqrty";
const MIN_CHAR_CONFIDENCE = 0.8;
const MIN_DISTINCT = 2;
/** A longer run of lower-case letters needs only one distinct letter. */
const MIN_RUN = 3;
/** The run must cover this share of the text, so a slogan beside digits does not count. */
const MIN_RUN_SHARE = 0.4;
const MIN_LENGTH_SHARE = 0.6;
const MAX_SHARED_DIGITS = 2;
const MAX_CROPS = 3;
/** Vertical cuts tried per crop. Taller signs leave margins the line reader handles badly. */
const CUTS: readonly (readonly [number, number])[] = [
    [0, 1],
    [0.12, 0.88],
];
const LOOKALIKES: Readonly<Record<string, string>> = { O: "0", I: "1", Z: "2", S: "5", B: "8" };

export type CasedReader = (image: RgbImage) => Promise<CasedText | null>;

/**
 * Whether the crops show a word in mixed case, as on many road signs, that
 * the plate model misread as `plateText`. Most of the best crops must agree.
 * Signs in capitals look like letter-only plates and pass.
 */
export async function isMixedCaseSign(
    images: readonly RgbImage[],
    plateText: string,
    read: CasedReader = readCasedText,
): Promise<boolean> {
    const checked = images.slice(0, MAX_CROPS);
    let hits = 0;
    for (const [index, image] of checked.entries()) {
        if (await isMixedCaseCrop(image, plateText, read)) hits += 1;
        if (hits * 2 > checked.length) return true;
        if ((hits + checked.length - index - 1) * 2 <= checked.length) return false;
    }
    return false;
}

async function isMixedCaseCrop(image: RgbImage, plateText: string, read: CasedReader): Promise<boolean> {
    let isHit = false;
    for (const [top, bottom] of CUTS) {
        const cut =
            top === 0 && bottom === 1
                ? image
                : cropImage(image, { x: 0, y: top * image.height, w: image.width, h: (bottom - top) * image.height });
        const line = cut ? await read(cut) : null;
        if (!line) continue;
        if (confirmsPlate(line.text, plateText)) return false;
        isHit ||= isMisreadWord(line, plateText);
    }
    return isHit;
}

/** Whether a general reading of the crop spells a word that `plateText` garbles. */
export function isMisreadWord(line: CasedText, plateText: string): boolean {
    const { text, charConfidences } = line;
    if (text.length < MIN_LENGTH_SHARE * plateText.length) return false;
    // Capitals misread as lower case still spell the plate.
    if (plateDistance(fold(text), fold(plateText)) === 0) return false;
    if (sharedLength(digitsOf(text), digitsOf(plateText)) > MAX_SHARED_DIGITS) return false;

    const start = fold(plateText.slice(0, 2));
    for (const match of text.matchAll(/[a-z]+/g)) {
        const from = match.index;
        const run = match[0];
        if (run.length < MIN_RUN_SHARE * text.length) continue;
        // The capital that opens the word ties it to the plate reading; an
        // overlay or slogan across the plate starts elsewhere.
        const capital = text[from - 1];
        if (!capital || !/[A-Z]/.test(capital) || !start.includes(fold(capital))) continue;
        let total = 0;
        let distinct = 0;
        for (let i = 0; i < run.length; i += 1) {
            if ((charConfidences[from + i] ?? 0) < MIN_CHAR_CONFIDENCE) continue;
            total += 1;
            if (DISTINCT_LOWER.includes(run[i]!)) distinct += 1;
        }
        if (distinct >= MIN_DISTINCT || (distinct >= 1 && total >= MIN_RUN)) return true;
    }
    return false;
}

function confirmsPlate(text: string, plateText: string): boolean {
    return !/[a-z]{2}/.test(text) && plateDistance(fold(text), fold(plateText)) <= 1;
}

function fold(text: string): string {
    return text.toUpperCase().replace(/[OIZSB]/g, (char) => LOOKALIKES[char]!);
}

function digitsOf(text: string): string {
    return text.replace(/\D/g, "");
}

/** Length of the longest common subsequence. */
function sharedLength(a: string, b: string): number {
    let previous = new Array<number>(b.length + 1).fill(0);
    for (let i = 0; i < a.length; i += 1) {
        const current = [0];
        for (let j = 0; j < b.length; j += 1) {
            current.push(a[i] === b[j] ? previous[j]! + 1 : Math.max(previous[j + 1]!, current[j]!));
        }
        previous = current;
    }
    return previous[b.length]!;
}
