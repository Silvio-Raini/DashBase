import { medianOf } from "../following-distance/plate-scale.js";
import { type Rect, type RgbImage, resample, wholeOf } from "./image.js";

const W = 64;
const H = 36;
const COLS = 8;
const ROWS = 6;
/** Mean change of brightness, of 255, in a block of the roadside. */
const MOVING_CHANGE = 6;
/** Share of the roadside blocks that must change. */
const MOVING_SHARE = 0.5;

/** A small gray copy of the frame. */
export function thumbnail(image: RgbImage): Float32Array {
    const pixels = resample(image, wholeOf(image), W, H);
    const out = new Float32Array(W * H);
    for (let i = 0; i < out.length; i += 1) {
        out[i] = 0.299 * pixels[i * 3]! + 0.587 * pixels[i * 3 + 1]! + 0.114 * pixels[i * 3 + 2]!;
    }
    return out;
}

/**
 * Whether the camera moved between two thumbnails. Looks at the sides of the
 * frame, where passing scenery shows, and ignores detected objects, so that
 * traffic crossing in front of a waiting car does not count.
 */
export function hasMoved(before: Float32Array, after: Float32Array, objects: readonly Rect[]): boolean {
    const bw = W / COLS;
    const bh = H / ROWS;
    const changes: number[] = [];
    let shift = 0;
    for (let i = 0; i < before.length; i += 1) shift += (after[i]! - before[i]!) / before.length;
    for (let row = 1; row < ROWS - 1; row += 1) {
        for (const col of [0, 1, COLS - 2, COLS - 1]) {
            const x0 = col * bw;
            const y0 = row * bh;
            const cx = (x0 + bw / 2) / W;
            const cy = (y0 + bh / 2) / H;
            if (objects.some((o) => cx > o.x && cx < o.x + o.w && cy > o.y && cy < o.y + o.h)) continue;
            let sum = 0;
            for (let y = y0; y < y0 + bh; y += 1) {
                for (let x = x0; x < x0 + bw; x += 1) sum += Math.abs(after[y * W + x]! - before[y * W + x]! - shift);
            }
            changes.push(sum / (bw * bh));
        }
    }
    if (changes.length < 4) return false;
    return changes.filter((c) => c >= MOVING_CHANGE).length >= changes.length * MOVING_SHARE;
}

/** Evens out single odd readings. */
export function smoothMotion(readings: readonly boolean[]): boolean[] {
    return readings.map((_, i) => {
        const around = readings.slice(Math.max(0, i - 2), i + 3).map(Number);
        return medianOf(around) >= 0.5;
    });
}
