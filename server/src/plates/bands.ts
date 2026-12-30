import { cropImage, type Rect, type RgbImage, toGray } from "./image.js";

export interface PlateBands {
    left: Rect | null;
    right: Rect | null;
}

/** Share of the crop searched at each edge; detector boxes add some margin. */
const SEARCH_SHARE = 0.25;
const MIN_BAND_SHARE = 0.035;
const MAX_BAND_SHARE = 0.16;
const MAX_EDGE_GAP_SHARE = 0.16;
const MIN_COLUMN_FILL = 0.3;
const MIN_BAND_HEIGHT_SHARE = 0.35;
/** Share of the crop width just inside a band that shows the plate ground. */
const GROUND_SHARE = 0.06;

/** Finds the blue strips at the left and right edge of a plate crop. */
export function findBands(image: RgbImage): PlateBands {
    const mask = blueMask(image);
    const gray = toGray(image);
    const left = findBand(image, mask, gray, false, 0, image.height);
    if (!left) return { left, right: findBand(image, mask, gray, true, 0, image.height) };
    // A French right band shows a logo above the code, so only its lower half is blue.
    const whole = findBand(image, mask, gray, true, 0, image.height);
    if (whole && isMirror(left, whole)) {
        const isLowerHalf = whole.h < left.h * 0.75 && whole.y > left.y;
        return { left, right: isLowerHalf ? { ...whole, y: left.y, h: whole.y + whole.h - left.y } : whole };
    }
    const middle = Math.round(left.y + left.h / 2);
    const lower = findBand(image, mask, gray, true, middle, left.y + left.h);
    if (!lower || !hasSimilarWidth(left, lower)) return { left, right: null };
    return { left, right: { x: lower.x, y: left.y, w: lower.w, h: left.h } };
}

/** Both strips of one plate share their position. */
function isMirror(left: Rect, right: Rect): boolean {
    const shared = Math.min(left.y + left.h, right.y + right.h) - Math.max(left.y, right.y);
    return shared >= 0.5 * Math.min(left.h, right.h) && hasSimilarWidth(left, right);
}

function hasSimilarWidth(a: Rect, b: Rect): boolean {
    return Math.max(a.w, b.w) <= 2.5 * Math.min(a.w, b.w);
}

export function isBandBlue(r: number, g: number, b: number): boolean {
    const max = Math.max(r, g, b);
    if (max !== b || max < 50) return false;
    const delta = max - Math.min(r, g, b);
    if (delta < 20 || delta / max < 0.25) return false;
    const hue = 240 + (60 * (r - g)) / delta;
    return hue >= 200 && hue <= 255;
}

function blueMask(image: RgbImage): Uint8Array {
    const mask = new Uint8Array(image.width * image.height);
    for (let i = 0; i < mask.length; i += 1) {
        if (isBandBlue(image.data[i * 3]!, image.data[i * 3 + 1]!, image.data[i * 3 + 2]!)) mask[i] = 1;
    }
    return mask;
}

function findBand(
    image: RgbImage,
    mask: Uint8Array,
    gray: Float32Array,
    fromRight: boolean,
    from: number,
    to: number,
): Rect | null {
    const { width, height } = image;
    const span = to - from;
    const isPartial = span < height;
    const search = Math.floor(width * SEARCH_SHARE);
    const column = (i: number) => (fromRight ? width - 1 - i : i);
    const fill = new Float32Array(search);
    for (let i = 0; i < search; i += 1) {
        let count = 0;
        for (let y = from; y < to; y += 1) count += mask[y * width + column(i)]!;
        fill[i] = count / span;
    }
    const peak = Math.max(0, ...fill);
    if (peak < MIN_COLUMN_FILL) return null;
    const threshold = Math.max(MIN_COLUMN_FILL * 0.7, peak * 0.5);

    const [bestStart, bestLength] = longestRun(fill, threshold, Math.max(1, Math.round(width * 0.01)));
    if (bestLength < Math.max(3, width * MIN_BAND_SHARE) || bestLength > width * MAX_BAND_SHARE) return null;
    if (bestStart > width * MAX_EDGE_GAP_SHARE) return null;
    // Blue that runs on into the plate is a blue plate or background.
    if (bestStart + bestLength >= search - 1) return null;

    // The plate ground beside the band is bright; this cuts off blue bodywork.
    const inner = bestStart + bestLength;
    const groundSpan = Math.max(2, Math.round(width * GROUND_SHARE));
    const ground = new Float32Array(height);
    for (let y = 0; y < height; y += 1) {
        let brightest = 0;
        for (let i = inner; i < Math.min(width, inner + groundSpan * 2); i += 1) {
            brightest = Math.max(brightest, gray[y * width + column(i)]!);
        }
        ground[y] = brightest;
    }
    const groundPeak = Float32Array.from(ground).sort()[Math.floor(height * 0.9)]!;
    if (groundPeak < 80) return null;

    const x = fromRight ? width - bestStart - bestLength : bestStart;
    const rows = new Float32Array(height);
    for (let y = 0; y < height; y += 1) {
        if (ground[y]! < groundPeak * 0.55) continue;
        let count = 0;
        for (let i = 0; i < bestLength; i += 1) count += mask[y * width + x + i]!;
        rows[y] = count / bestLength;
    }
    if (isPartial) {
        let filled = 0;
        for (let y = from; y < to; y += 1) if (rows[y]! >= 0.3) filled += 1;
        return filled >= span * 0.5 ? { x, y: from, w: bestLength, h: span } : null;
    }
    const [top, h] = longestRun(rows, 0.3, Math.max(1, Math.round(height * 0.12)));
    if (h < height * MIN_BAND_HEIGHT_SHARE || h < bestLength * 1.2) return null;
    return { x, y: top, w: bestLength, h };
}

/** Start and length of the longest run at or above `threshold`; glyphs leave short gaps. */
function longestRun(values: Float32Array, threshold: number, allowedGap: number): [number, number] {
    let start = -1;
    let bestStart = 0;
    let bestLength = 0;
    let gap = 0;
    for (let i = 0; i < values.length; i += 1) {
        if (values[i]! >= threshold) {
            if (start < 0) start = i;
            gap = 0;
            if (i - start + 1 > bestLength) {
                bestStart = start;
                bestLength = i - start + 1;
            }
        } else if (start >= 0) {
            gap += 1;
            if (gap > allowedGap) start = -1;
        }
    }
    return [bestStart, bestLength];
}

/** The lower part of a band, where the country or region code is printed. */
export function cropBandCode(image: RgbImage, band: Rect): RgbImage | null {
    const crop = cropImage(image, { x: band.x, y: band.y + band.h * 0.55, w: band.w, h: band.h * 0.42 });
    return crop && crop.height >= 4 ? crop : null;
}

/** How much bluer than the plate ground a faded band must be, in 8-bit levels. */
const MIN_FADED_TINT = 12;
const MIN_FADED_FILL = 0.4;

/**
 * Locates the right band of a plate known to carry one. Large glyphs eat into
 * the measured width, so it takes at least the width of the left band. A band
 * too faded for `findBands` is sought opposite the left one.
 */
export function locateRightBand(image: RgbImage, bands: PlateBands): Rect | null {
    const { left, right } = bands;
    if (!left) return right;
    if (right) {
        if (right.w >= left.w) return right;
        return { ...right, x: right.x - (left.w - right.w) / 2, w: left.w };
    }
    // Two-line plates do not mirror their bands.
    if (image.width < image.height * 2.5) return null;
    const tint = (x: number, y: number) => {
        const i = (y * image.width + x) * 3;
        return image.data[i + 2]! - image.data[i]!;
    };
    const top = Math.round(left.y + left.h / 2);
    const bottom = Math.min(image.height, Math.round(left.y + left.h));
    const ground: number[] = [];
    const step = Math.max(1, Math.round(image.width / 100));
    for (let y = top; y < bottom; y += 1) {
        for (let x = Math.round(image.width * 0.3); x < image.width * 0.7; x += step) ground.push(tint(x, y));
    }
    if (ground.length === 0) return null;
    const base = ground.sort((a, b) => a - b)[Math.floor(ground.length / 2)]!;
    const mirrored = image.width - left.x - left.w;
    let best = 0;
    let bestX = mirrored;
    const reach = Math.round(left.w / 2);
    for (let x = Math.max(0, mirrored - reach); x <= Math.min(image.width - left.w, mirrored + reach); x += 1) {
        let count = 0;
        for (let y = top; y < bottom; y += 1) {
            for (let i = 0; i < left.w; i += 1) if (tint(x + i, y) - base >= MIN_FADED_TINT) count += 1;
        }
        const fill = count / ((bottom - top) * left.w);
        if (fill > best) {
            best = fill;
            bestX = x;
        }
    }
    return best >= MIN_FADED_FILL ? { x: bestX, y: left.y, w: left.w, h: left.h } : null;
}

/** A roomier cut of the code, for when the tight one clips a glyph. */
export function cropBandCodeWide(image: RgbImage, band: Rect): RgbImage | null {
    const crop = cropImage(image, {
        x: band.x - band.w * 0.2,
        y: band.y + band.h * 0.5,
        w: band.w * 1.4,
        h: band.h * 0.5,
    });
    return crop && crop.height >= 4 ? crop : null;
}
