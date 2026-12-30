import { cropImage, type RgbImage } from "./image.js";
import { readPlateCrop } from "./ocr.js";

const FIRST_CUT = 0.14;
const LAST_CUT = 0.56;
const CUT_STEP = 0.04;
const MIN_VOTES = 2;
const MIN_LEAD = 1.5;
const COMPARED_CHARS = 4;

export type RemainderReader = (image: RgbImage) => Promise<string | null>;

/**
 * Measures how many leading characters form the region code. The crop is cut
 * at several places and the remainder read each time. The wide gap behind the
 * code holds the most cuts, so the remainder that starts there comes up most.
 * Null when no candidate leads clearly.
 */
export async function measurePrefixLength(
    image: RgbImage,
    text: string,
    lengths: readonly number[],
    read: RemainderReader = readRemainder,
): Promise<number | null> {
    if (lengths.length < 2) return null;
    const votes = new Map<number, number>(lengths.map((length) => [length, 0]));
    const longest = Math.max(...lengths);
    for (let share = FIRST_CUT; share <= LAST_CUT; share += CUT_STEP) {
        const x = Math.round(image.width * share);
        const rest = cropImage(image, { x, y: 0, w: image.width - x, h: image.height });
        const remainder = rest ? await read(rest) : null;
        if (!remainder) continue;
        const hit = lengths.find((length) => isRemainder(remainder, text.slice(length)));
        if (hit !== undefined) {
            votes.set(hit, votes.get(hit)! + 1);
            continue;
        }
        // Past every candidate gap; later cuts cannot add votes.
        const tail = text.slice(longest + 1);
        if (tail.length >= 2 && isRemainder(remainder, tail)) break;
    }
    const [first, second] = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    if (!first || !second || first[1] < MIN_VOTES || first[1] < second[1] * MIN_LEAD) return null;
    return first[0];
}

function isRemainder(read: string, expected: string): boolean {
    const count = Math.min(expected.length, COMPARED_CHARS);
    return Math.abs(read.length - expected.length) <= 1 && read.slice(0, count) === expected.slice(0, count);
}

async function readRemainder(image: RgbImage): Promise<string | null> {
    return (await readPlateCrop(image))?.text ?? null;
}
