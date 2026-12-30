import { type Rect, type RgbImage, resample } from "./image.js";
import type { LightState } from "./types.js";

const SIDE = 64;
const MIN_SATURATION = 140 / 255;
const MIN_VALUE = 110;
const STATES: readonly LightState[] = ["red", "yellow", "green"];

/** The color of the lit lamp in a traffic light, or `unknown` when none stands out. */
export function lightColor(image: RgbImage, box: Rect): LightState {
    if (Math.min(box.w, box.h) < 6) return "unknown";
    const scale = Math.min(1, SIDE / Math.max(box.w, box.h));
    const w = Math.max(1, Math.round(box.w * scale));
    const h = Math.max(1, Math.round(box.h * scale));
    const pixels = resample(image, box, w, h);
    const mx = Math.floor(w * 0.1);
    const my = Math.floor(h * 0.1);
    const hue: number[] = [];
    const sat: number[] = [];
    const val: number[] = [];
    for (let y = my; y < h - my; y += 1) {
        for (let x = mx; x < w - mx; x += 1) {
            const i = (y * w + x) * 3;
            const r = pixels[i]!;
            const g = pixels[i + 1]!;
            const b = pixels[i + 2]!;
            const v = Math.max(r, g, b);
            const d = v - Math.min(r, g, b);
            let angle = 0;
            if (d > 0) {
                if (v === r) angle = ((g - b) / d + 6) % 6;
                else if (v === g) angle = (b - r) / d + 2;
                else angle = (r - g) / d + 4;
            }
            hue.push(angle * 60);
            sat.push(v > 0 ? d / v : 0);
            val.push(v);
        }
    }
    const sorted = [...val].sort((a, b) => a - b);
    const n = sorted.length;
    const floor = Math.max(MIN_VALUE, 0.5 * sorted[Math.floor(n * 0.99)]!, sorted[n >> 1]! + 40);
    const counts = [0, 0, 0];
    for (let i = 0; i < n; i += 1) {
        if (sat[i]! < MIN_SATURATION || val[i]! < floor) continue;
        const a = hue[i]!;
        if (a <= 20 || a >= 320) counts[0]! += 1;
        else if (a <= 64) counts[1]! += 1;
        else if (a >= 80 && a <= 200) counts[2]! += 1;
    }
    const total = counts[0]! + counts[1]! + counts[2]!;
    const top = Math.max(...counts);
    if (top < Math.max(3, n * 0.01) || top > n * 0.35 || top / total < 0.7) return "unknown";
    return STATES[counts.indexOf(top)]!;
}
