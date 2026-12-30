import type { Rect, RgbImage } from "../plates/image.js";

/** A run of glyphs on one baseline. */
export interface TextRow {
    /** Tight box around the glyphs. */
    box: Rect;
    /** Height of a typical glyph. */
    glyphH: number;
    /** Horizontal gaps wider than the spacing inside words, widest first. */
    gaps: { x: number; w: number }[];
    score: number;
}

interface Glyph {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    area: number;
}

const MIN_GLYPH_H = 7;
const MIN_CONTRAST = 40;
const MIN_BRIGHTNESS = 110;

/** Finds rows of bright text in `image`, the most text-like first. */
export function findTextRows(image: RgbImage, maxGlyphH: number): TextRow[] {
    const { width, height } = image;
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i += 1) {
        const r = image.data[i * 3]!;
        const g = image.data[i * 3 + 1]!;
        const b = image.data[i * 3 + 2]!;
        // The brightest channel keeps colored text visible.
        gray[i] = Math.max(r, g, b);
    }
    const radius = Math.max(3, Math.round(maxGlyphH / 5));
    const background = morph(morph(gray, width, height, radius, false), width, height, radius, true);
    const mask = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i += 1) {
        if (gray[i]! >= MIN_BRIGHTNESS && gray[i]! - background[i]! >= MIN_CONTRAST) mask[i] = 1;
    }
    const glyphs = components(mask, width, height).filter((glyph) => isGlyph(glyph, maxGlyphH));
    return mergeRows(groupRows(glyphs))
        .map(rowOf)
        .filter((row): row is TextRow => row !== null)
        .sort((a, b) => b.score - a.score);
}

/** Separable square erosion or dilation. */
function morph(src: Uint8Array, width: number, height: number, r: number, isMax: boolean): Uint8Array {
    const tmp = new Uint8Array(src.length);
    const out = new Uint8Array(src.length);
    pass(src, tmp, width, height, 1, width, r, isMax);
    pass(tmp, out, height, width, width, 1, r, isMax);
    return out;
}

/** van Herk/Gil-Werman running minimum or maximum along one axis. */
function pass(
    src: Uint8Array,
    dst: Uint8Array,
    n: number,
    lines: number,
    step: number,
    stride: number,
    r: number,
    isMax: boolean,
): void {
    const k = 2 * r + 1;
    const len = n + 2 * r;
    const fill = isMax ? 0 : 255;
    const buf = new Uint8Array(len);
    const left = new Uint8Array(len);
    const right = new Uint8Array(len);
    const pick = isMax ? Math.max : Math.min;
    for (let line = 0; line < lines; line += 1) {
        const base = line * stride;
        buf.fill(fill);
        for (let i = 0; i < n; i += 1) buf[i + r] = src[base + i * step]!;
        for (let i = 0; i < len; i += 1) left[i] = i % k === 0 ? buf[i]! : pick(left[i - 1]!, buf[i]!);
        for (let i = len - 1; i >= 0; i -= 1) {
            right[i] = i === len - 1 || (i + 1) % k === 0 ? buf[i]! : pick(right[i + 1]!, buf[i]!);
        }
        for (let i = 0; i < n; i += 1) dst[base + i * step] = pick(right[i]!, left[i + k - 1]!);
    }
}

function components(mask: Uint8Array, width: number, height: number): Glyph[] {
    const seen = new Uint8Array(mask.length);
    const stack = new Int32Array(mask.length);
    const found: Glyph[] = [];
    for (let start = 0; start < mask.length; start += 1) {
        if (!mask[start] || seen[start]) continue;
        let top = 0;
        stack[top++] = start;
        seen[start] = 1;
        const glyph: Glyph = { x0: width, y0: height, x1: 0, y1: 0, area: 0 };
        while (top > 0) {
            const i = stack[--top]!;
            const x = i % width;
            const y = (i - x) / width;
            glyph.area += 1;
            if (x < glyph.x0) glyph.x0 = x;
            if (x > glyph.x1) glyph.x1 = x;
            if (y < glyph.y0) glyph.y0 = y;
            if (y > glyph.y1) glyph.y1 = y;
            for (let dy = -1; dy <= 1; dy += 1) {
                const ny = y + dy;
                if (ny < 0 || ny >= height) continue;
                for (let dx = -1; dx <= 1; dx += 1) {
                    const nx = x + dx;
                    if (nx < 0 || nx >= width) continue;
                    const j = ny * width + nx;
                    if (mask[j] && !seen[j]) {
                        seen[j] = 1;
                        stack[top++] = j;
                    }
                }
            }
        }
        found.push(glyph);
    }
    return found;
}

const hOf = (g: Glyph) => g.y1 - g.y0 + 1;
const wOf = (g: Glyph) => g.x1 - g.x0 + 1;

function isGlyph(g: Glyph, maxGlyphH: number): boolean {
    const h = hOf(g);
    const w = wOf(g);
    if (h < MIN_GLYPH_H || h > maxGlyphH) return false;
    // Compression can join a few neighboring glyphs.
    if (w > h * 3) return false;
    return g.area / (w * h) > 0.12;
}

interface Group {
    glyphs: Glyph[];
    x1: number;
    cy: number;
    h: number;
}

function groupRows(glyphs: Glyph[]): Glyph[][] {
    const sorted = glyphs.slice().sort((a, b) => a.x0 - b.x0);
    const groups: Group[] = [];
    for (const glyph of sorted) {
        const h = hOf(glyph);
        const cy = (glyph.y0 + glyph.y1) / 2;
        let best: Group | null = null;
        let bestGap = Number.POSITIVE_INFINITY;
        for (const group of groups) {
            const gap = glyph.x0 - group.x1;
            const ref = Math.max(h, group.h);
            if (gap > ref * 2) continue;
            if (Math.min(h, group.h) / ref < 0.6) continue;
            if (Math.abs(cy - group.cy) > ref * 0.35) continue;
            if (gap < bestGap) {
                best = group;
                bestGap = gap;
            }
        }
        if (!best) {
            groups.push({ glyphs: [glyph], x1: glyph.x1, cy, h });
            continue;
        }
        best.glyphs.push(glyph);
        best.x1 = Math.max(best.x1, glyph.x1);
        const n = Math.min(best.glyphs.length, 8);
        best.cy += (cy - best.cy) / n;
        best.h += (h - best.h) / n;
    }
    return groups.map((group) => group.glyphs);
}

/** Joins pieces of one row that a wide space or a lost glyph kept apart. */
function mergeRows(groups: Glyph[][]): Glyph[][] {
    const rows = groups
        .filter((glyphs) => glyphs.length >= 3)
        .map((glyphs) => ({ glyphs: glyphs.slice(), ...extent(glyphs) }))
        .sort((a, b) => a.x0 - b.x0);
    const merged: typeof rows = [];
    for (const row of rows) {
        const left = merged.find((other) => {
            const h = Math.max(other.h, row.h);
            return (
                Math.min(other.h, row.h) >= h * 0.75 &&
                Math.abs(other.bottom - row.bottom) <= h * 0.25 &&
                row.x0 - other.x1 <= h * 3
            );
        });
        if (!left) {
            merged.push(row);
            continue;
        }
        left.glyphs.push(...row.glyphs);
        left.glyphs.sort((a, b) => a.x0 - b.x0);
        Object.assign(left, extent(left.glyphs));
    }
    return merged.map((row) => row.glyphs);
}

function extent(glyphs: readonly Glyph[]): { x0: number; x1: number; h: number; bottom: number } {
    return {
        x0: Math.min(...glyphs.map((g) => g.x0)),
        x1: Math.max(...glyphs.map((g) => g.x1)),
        h: median(glyphs.map(hOf)),
        bottom: median(glyphs.map((g) => g.y1)),
    };
}

function median(values: number[]): number {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
}

function rowOf(glyphs: Glyph[]): TextRow | null {
    if (glyphs.length < 4) return null;
    const glyphH = median(glyphs.map(hOf));
    const bottom = median(glyphs.map((g) => g.y1));
    const aligned = glyphs.filter((g) => Math.abs(g.y1 - bottom) <= glyphH * 0.2);
    if (aligned.length < 4 || aligned.length < glyphs.length * 0.6) return null;
    const x0 = Math.min(...glyphs.map((g) => g.x0));
    const x1 = Math.max(...glyphs.map((g) => g.x1));
    const y0 = median(aligned.map((g) => g.y0));
    const w = x1 - x0 + 1;
    if (w < glyphH * 3) return null;
    const gaps: { x: number; w: number }[] = [];
    let reach = glyphs[0]!.x1;
    for (const glyph of glyphs.slice(1)) {
        const gap = glyph.x0 - reach - 1;
        if (gap > 0) gaps.push({ x: reach + 1 + gap / 2, w: gap });
        reach = Math.max(reach, glyph.x1);
    }
    // A decimal point leaves a gap of about half a glyph inside a number.
    const widest = Math.max(0, ...gaps.map((gap) => gap.w));
    const spaces = gaps.filter((gap) => gap.w >= Math.max(glyphH * 0.6, widest * 0.75)).sort((a, b) => b.w - a.w);
    const density = aligned.length / (w / glyphH);
    return {
        box: { x: x0, y: y0, w, h: bottom - y0 + 1 },
        glyphH,
        gaps: spaces,
        score: aligned.length * Math.min(1, density),
    };
}
