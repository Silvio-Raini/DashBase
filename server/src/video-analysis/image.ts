import type { Rect, RgbImage } from "../plates/image.js";

export type { Rect, RgbImage };

const MAX_TAPS = 4;

/**
 * Stretches `rect` of the image to `width` by `height`. Shrinking averages
 * several samples per pixel, enlarging interpolates. `isBgr` swaps the channels.
 */
export function resample(image: RgbImage, rect: Rect, width: number, height: number, isBgr = false): Uint8Array {
    const out = new Uint8Array(width * height * 3);
    const stepX = rect.w / width;
    const stepY = rect.h / height;
    const tapsX = Math.max(1, Math.min(MAX_TAPS, Math.round(stepX)));
    const tapsY = Math.max(1, Math.min(MAX_TAPS, Math.round(stepY)));
    const first = isBgr ? 2 : 0;
    const last = 2 - first;
    const src = image.data;
    if (tapsX === 1 && tapsY === 1) {
        const xs = axis(rect.x, stepX, width, image.width);
        const ys = axis(rect.y, stepY, height, image.height);
        for (let y = 0; y < height; y += 1) {
            const top = ys.low[y]! * image.width;
            const bottom = ys.high[y]! * image.width;
            const fy = ys.share[y]!;
            for (let x = 0; x < width; x += 1) {
                const a = (top + xs.low[x]!) * 3;
                const b = (top + xs.high[x]!) * 3;
                const c = (bottom + xs.low[x]!) * 3;
                const d = (bottom + xs.high[x]!) * 3;
                const fx = xs.share[x]!;
                const o = (y * width + x) * 3;
                for (let k = 0; k < 3; k += 1) {
                    const upper = src[a + k]! + (src[b + k]! - src[a + k]!) * fx;
                    const lower = src[c + k]! + (src[d + k]! - src[c + k]!) * fx;
                    out[o + (isBgr ? 2 - k : k)] = Math.round(upper + (lower - upper) * fy);
                }
            }
        }
        return out;
    }
    const cols = taps(rect.x, stepX, width, tapsX, image.width);
    const rows = taps(rect.y, stepY, height, tapsY, image.height);
    const count = tapsX * tapsY;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            let r = 0;
            let g = 0;
            let b = 0;
            for (let j = 0; j < tapsY; j += 1) {
                const row = rows[y * tapsY + j]! * image.width;
                for (let i = 0; i < tapsX; i += 1) {
                    const s = (row + cols[x * tapsX + i]!) * 3;
                    r += src[s]!;
                    g += src[s + 1]!;
                    b += src[s + 2]!;
                }
            }
            const o = (y * width + x) * 3;
            out[o + first] = Math.round(r / count);
            out[o + 1] = Math.round(g / count);
            out[o + last] = Math.round(b / count);
        }
    }
    return out;
}

function axis(start: number, step: number, count: number, limit: number) {
    const low = new Int32Array(count);
    const high = new Int32Array(count);
    const share = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
        const at = Math.min(limit - 1, Math.max(0, start + (i + 0.5) * step - 0.5));
        low[i] = Math.floor(at);
        high[i] = Math.min(limit - 1, low[i]! + 1);
        share[i] = at - low[i]!;
    }
    return { low, high, share };
}

function taps(start: number, step: number, count: number, n: number, limit: number): Int32Array {
    const out = new Int32Array(count * n);
    for (let i = 0; i < count * n; i += 1) {
        out[i] = Math.min(limit - 1, Math.max(0, Math.floor(start + ((i + 0.5) / n) * step)));
    }
    return out;
}

export function wholeOf(image: RgbImage): Rect {
    return { x: 0, y: 0, w: image.width, h: image.height };
}

/** `rect` grown by `share` of its size on every side, cut to the image. */
export function padded(rect: Rect, share: number, image: { width: number; height: number }): Rect {
    const left = Math.max(0, rect.x - rect.w * share);
    const top = Math.max(0, rect.y - rect.h * share);
    const right = Math.min(image.width, rect.x + rect.w * (1 + share));
    const bottom = Math.min(image.height, rect.y + rect.h * (1 + share));
    return { x: left, y: top, w: right - left, h: bottom - top };
}

export function overlapArea(a: Rect, b: Rect): number {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
}

export function unionOf(a: Rect, b: Rect): Rect {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Turns a square of interleaved pixels 90 degrees counterclockwise. */
export function turnedLeft(pixels: Uint8Array, side: number): Uint8Array {
    const out = new Uint8Array(pixels.length);
    for (let y = 0; y < side; y += 1) {
        for (let x = 0; x < side; x += 1) {
            const from = (y * side + x) * 3;
            const to = ((side - 1 - x) * side + y) * 3;
            out[to] = pixels[from]!;
            out[to + 1] = pixels[from + 1]!;
            out[to + 2] = pixels[from + 2]!;
        }
    }
    return out;
}
