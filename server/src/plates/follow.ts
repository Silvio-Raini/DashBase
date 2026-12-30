import type { Rect } from "./image.js";

/** Frames per second on which plates are followed between detections. */
export const FOLLOW_FPS = 30;
/** Longest side of the gray frames the follower works on. */
const FOLLOW_SPAN_PX = 1280;
/** Least width of the compared patch at the resolution used. */
const COARSE_WIDTH_PX = 16;
const FINE_WIDTH_PX = 32;
const MAX_UNIT = 16;
const MIN_SCORE = 0.6;
const MIN_CONTRAST = 4;
const SCALE_EVERY = 3;
const SCALE_STEP = 0.05;
const SCALE_COLS = 24;
const SCALE_ROWS = 16;

export interface GrayImage {
    data: Uint8Array;
    width: number;
    height: number;
}

export interface FollowFrame extends GrayImage {
    t: number;
}

/** Motion per followed frame. */
export interface FollowMotion {
    vx: number;
    vy: number;
    growth: number;
}

export type FollowLoss = "left" | "lost";

/** Part of a frame shrunk by `unit`; `left` and `top` count in shrunk pixels. */
interface View extends GrayImage {
    left: number;
    top: number;
    unit: number;
}

interface Patch {
    values: Float32Array;
    cols: number;
    rows: number;
    /** Offset of the patch's top left from the plate center, in view pixels. */
    ox: number;
    oy: number;
    norm: number;
}

interface Hit {
    x: number;
    y: number;
    score: number;
}

interface Anchor {
    frame: FollowFrame;
    cx: number;
    cy: number;
    w: number;
    h: number;
    steps: number;
}

export function followSize(width: number, height: number): { width: number; height: number } {
    const scale = Math.min(1, FOLLOW_SPAN_PX / Math.max(width, height));
    return {
        width: Math.max(2, Math.round((width * scale) / 2) * 2),
        height: Math.max(2, Math.round((height * scale) / 2) * 2),
    };
}

/**
 * Follows one plate through consecutive gray frames by matching the patch
 * around it. Coordinates are pixels of the gray frames.
 */
export class PlateFollower {
    private cx: number;
    private cy: number;
    private w: number;
    private h: number;
    private vx = 0;
    private vy = 0;
    private growth = 1;
    private steps = 0;
    private frame: FollowFrame;
    private anchor: Anchor;
    loss: FollowLoss | null = null;
    score = 1;

    constructor(frame: FollowFrame, box: Rect, motion?: FollowMotion) {
        this.frame = frame;
        this.cx = box.x + box.w / 2;
        this.cy = box.y + box.h / 2;
        this.w = box.w;
        this.h = box.h;
        this.anchor = this.anchorHere();
        if (motion) {
            this.vx = motion.vx;
            this.vy = motion.vy;
            this.growth = motion.growth;
            this.steps = 1;
        }
    }

    get box(): Rect {
        return { x: this.cx - this.w / 2, y: this.cy - this.h / 2, w: this.w, h: this.h };
    }

    get motion(): FollowMotion | undefined {
        return this.steps > 0 ? { vx: this.vx, vy: this.vy, growth: this.growth } : undefined;
    }

    /** Moves to the next frame. False once the plate is gone. */
    step(next: FollowFrame): boolean {
        if (this.loss) return false;
        const px = this.cx + this.vx;
        const py = this.cy + this.vy;
        if (isOutside(next, px, py)) return this.lose("left");
        const loss: FollowLoss = this.isNearEdge() ? "left" : "lost";

        const isFirst = this.steps === 0;
        const speed = Math.hypot(this.vx, this.vy);
        // The first step knows no motion yet and looks further.
        const rx = isFirst ? Math.max(this.w * 1.8, 30) : Math.max(this.w * 0.5, speed * 0.6, 6);
        const ry = isFirst ? Math.max(this.w * 0.8, 14) : Math.max(this.w * 0.35, speed * 0.4, 5);
        const fine = unitFor(this.w, FINE_WIDTH_PX);
        const coarse = unitFor(this.w, COARSE_WIDTH_PX);
        let hit = this.locate(next, coarse, px, py, rx, ry);
        if (!hit) return this.lose(loss);
        if (fine < coarse) hit = this.locate(next, fine, hit.x, hit.y, coarse * 1.5, coarse * 1.5) ?? hit;
        if (hit.score < MIN_SCORE) return this.lose(loss);
        if (isOutside(next, hit.x, hit.y)) return this.lose("left");

        const blend = isFirst ? 1 : 0.7;
        this.vx += (hit.x - this.cx - this.vx) * blend;
        this.vy += (hit.y - this.cy - this.vy) * blend;
        this.cx = hit.x;
        this.cy = hit.y;
        this.w *= this.growth;
        this.h *= this.growth;
        this.steps += 1;
        this.score = hit.score;
        this.frame = next;
        if (this.steps - this.anchor.steps >= SCALE_EVERY) this.measureGrowth();
        return true;
    }

    private locate(next: FollowFrame, unit: number, px: number, py: number, rx: number, ry: number): Hit | null {
        const span = spanOf(this.w, this.h);
        const area = this.patchArea(span);
        if (!area) return null;
        const from = viewOf(this.frame, unit, area.x, area.y, area.x + area.w, area.y + area.h);
        const patch = cutPatch(from, this.cx, this.cy);
        if (!patch) return null;
        const tx = px / unit + patch.ox;
        const ty = py / unit + patch.oy;
        const sx = rx / unit;
        const sy = ry / unit;
        const to = viewOf(
            next,
            unit,
            (tx - sx - 2) * unit,
            (ty - sy - 2) * unit,
            (tx + patch.cols + sx + 2) * unit,
            (ty + patch.rows + sy + 2) * unit,
        );
        const hit = search(to, patch, tx - to.left, ty - to.top, sx, sy);
        if (!hit) return null;
        return { x: (hit.x + to.left - patch.ox) * unit, y: (hit.y + to.top - patch.oy) * unit, score: hit.score };
    }

    /** The visible part of the area, with room left on the side the plate moves to. */
    private patchArea(span: { w: number; h: number }): Rect | null {
        const { width, height } = this.frame;
        const isFirst = this.steps === 0;
        const mx = isFirst ? this.w * 0.5 : Math.abs(this.vx) * 1.5;
        const my = isFirst ? this.h * 0.5 : Math.abs(this.vy) * 1.5;
        const cut = (keep: number): Rect | null => {
            const left = Math.max(isFirst || this.vx < 0 ? mx * keep : 0, this.cx - span.w / 2);
            const right = Math.min(width - (isFirst || this.vx > 0 ? mx * keep : 0), this.cx + span.w / 2);
            const top = Math.max(isFirst || this.vy < 0 ? my * keep : 0, this.cy - span.h / 2);
            const bottom = Math.min(height - (isFirst || this.vy > 0 ? my * keep : 0), this.cy + span.h / 2);
            if (right - left < span.w * 0.4 || bottom - top < span.h * 0.4) return null;
            return { x: left, y: top, w: right - left, h: bottom - top };
        };
        return cut(1) ?? cut(0);
    }

    /** Size changes too little between neighbours to measure; compare over several steps. */
    private measureGrowth(): void {
        const anchor = this.anchor;
        const count = this.steps - anchor.steps;
        const unit = unitFor(anchor.w, FINE_WIDTH_PX);
        const span = spanOf(anchor.w, anchor.h);
        const expected = this.w / anchor.w;
        const reachW = (span.w / 2) * expected * 1.2 + unit * 2;
        const reachH = (span.h / 2) * expected * 1.2 + unit * 2;
        const from = viewOf(
            anchor.frame,
            unit,
            anchor.cx - span.w,
            anchor.cy - span.h,
            anchor.cx + span.w,
            anchor.cy + span.h,
        );
        const to = viewOf(this.frame, unit, this.cx - reachW, this.cy - reachH, this.cx + reachW, this.cy + reachH);
        const source = new Float32Array(SCALE_COLS * SCALE_ROWS);
        const dxs = new Float32Array(source.length);
        const dys = new Float32Array(source.length);
        for (let i = 0; i < source.length; i += 1) {
            dxs[i] = (((i % SCALE_COLS) + 0.5) / SCALE_COLS - 0.5) * span.w;
            dys[i] = ((Math.floor(i / SCALE_COLS) + 0.5) / SCALE_ROWS - 0.5) * span.h;
            source[i] = sample(from, anchor.cx + dxs[i]!, anchor.cy + dys[i]!);
        }
        const scales: number[] = [];
        const scores: number[] = [];
        for (let k = -3; k <= 3; k += 1) {
            const scale = expected * (1 + k * SCALE_STEP);
            let sa = 0;
            let sb = 0;
            let saa = 0;
            let sbb = 0;
            let sab = 0;
            let n = 0;
            for (let i = 0; i < source.length; i += 1) {
                const a = source[i]!;
                if (a < 0) continue;
                const b = sample(to, this.cx + dxs[i]! * scale, this.cy + dys[i]! * scale);
                if (b < 0) continue;
                sa += a;
                sb += b;
                saa += a * a;
                sbb += b * b;
                sab += a * b;
                n += 1;
            }
            const energy = n > source.length / 2 ? (saa - (sa * sa) / n) * (sbb - (sb * sb) / n) : 0;
            scales.push(scale);
            scores.push(energy > 1 ? (sab - (sa * sb) / n) / Math.sqrt(energy) : -1);
        }
        const peak = Math.max(...scores);
        if (peak >= MIN_SCORE) {
            const at = scores.indexOf(peak);
            let scale = scales[at]!;
            if (at > 0 && at < scores.length - 1) {
                scale += parabola(scores[at - 1]!, peak, scores[at + 1]!) * expected * SCALE_STEP;
            }
            this.growth = Math.min(1.1, Math.max(0.91, scale ** (1 / count)));
            this.w = anchor.w * this.growth ** count;
            this.h = anchor.h * this.growth ** count;
        }
        this.anchor = this.anchorHere();
    }

    private anchorHere(): Anchor {
        return { frame: this.frame, cx: this.cx, cy: this.cy, w: this.w, h: this.h, steps: this.steps };
    }

    private isNearEdge(): boolean {
        const reach = this.w * 1.5 + Math.abs(this.vx) * 2;
        return this.cx < reach || this.cx > this.frame.width - reach || this.cy > this.frame.height - this.h * 2;
    }

    private lose(loss: FollowLoss): false {
        this.loss = loss;
        return false;
    }
}

/** The patch takes in the car around the plate, which carries more structure than the characters. */
function spanOf(w: number, h: number): { w: number; h: number } {
    return { w: w * 2, h: Math.min(w / 2.5, Math.max(h, w / 3.5)) * 3 };
}

function unitFor(w: number, width: number): number {
    let unit = 1;
    while (unit < MAX_UNIT && (w * 2) / (unit * 2) >= width) unit *= 2;
    return unit;
}

function isOutside(frame: GrayImage, x: number, y: number): boolean {
    return x < 0 || y < 0 || x > frame.width || y > frame.height;
}

/** Averages blocks of `unit` pixels on a grid fixed to the frame. */
function viewOf(frame: GrayImage, unit: number, x0: number, y0: number, x1: number, y1: number): View {
    const left = Math.max(0, Math.floor(x0 / unit));
    const top = Math.max(0, Math.floor(y0 / unit));
    const width = Math.max(0, Math.min(Math.floor(frame.width / unit), Math.ceil(x1 / unit)) - left);
    const height = Math.max(0, Math.min(Math.floor(frame.height / unit), Math.ceil(y1 / unit)) - top);
    const data = new Uint8Array(width * height);
    const src = frame.data;
    const stride = frame.width;
    // Large blocks need only a few taps per axis.
    const tap = Math.max(1, unit >> 1);
    const taps = (unit / tap) ** 2;
    for (let y = 0; y < height; y += 1) {
        const row = (top + y) * unit * stride;
        for (let x = 0; x < width; x += 1) {
            const start = row + (left + x) * unit;
            if (unit === 1) {
                data[y * width + x] = src[start]!;
                continue;
            }
            let sum = 0;
            for (let j = 0; j < unit; j += tap) {
                for (let i = 0; i < unit; i += tap) sum += src[start + j * stride + i]!;
            }
            data[y * width + x] = Math.round(sum / taps);
        }
    }
    return { data, width, height, left, top, unit };
}

function cutPatch(view: View, cx: number, cy: number): Patch | null {
    const { width: cols, height: rows, data } = view;
    if (cols < 6 || rows < 5) return null;
    const values = new Float32Array(cols * rows);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) sum += data[i]!;
    const mean = sum / data.length;
    let energy = 0;
    for (let i = 0; i < data.length; i += 1) {
        const v = data[i]! - mean;
        values[i] = v;
        energy += v * v;
    }
    if (Math.sqrt(energy / data.length) < MIN_CONTRAST) return null;
    return {
        values,
        cols,
        rows,
        ox: view.left - cx / view.unit,
        oy: view.top - cy / view.unit,
        norm: Math.sqrt(energy),
    };
}

/** Bilinear sample at frame coordinates; -1 outside the view. */
function sample(view: View, x: number, y: number): number {
    const fx = x / view.unit - 0.5 - view.left;
    const fy = y / view.unit - 0.5 - view.top;
    if (fx < 0 || fy < 0 || fx >= view.width - 1 || fy >= view.height - 1) return -1;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const ax = fx - x0;
    const ay = fy - y0;
    const d = view.data;
    const i = y0 * view.width + x0;
    const j = i + view.width;
    const a = d[i]! * (1 - ax) + d[i + 1]! * ax;
    const b = d[j]! * (1 - ax) + d[j + 1]! * ax;
    return a * (1 - ay) + b * ay;
}

/** Normalized cross-correlation of the patch placed with its top left at (x, y). */
function correlate(view: View, patch: Patch, x: number, y: number): number {
    const { cols, rows, values } = patch;
    if (x < 0 || y < 0 || x + cols > view.width || y + rows > view.height) return -1;
    const data = view.data;
    let sum = 0;
    let squares = 0;
    let cross = 0;
    let k = 0;
    for (let row = 0; row < rows; row += 1) {
        const start = (y + row) * view.width + x;
        for (let col = 0; col < cols; col += 1) {
            const v = data[start + col]!;
            sum += v;
            squares += v * v;
            cross += v * values[k++]!;
        }
    }
    const energy = squares - (sum * sum) / (cols * rows);
    return energy > 1 ? cross / (Math.sqrt(energy) * patch.norm) : -1;
}

function search(view: View, patch: Patch, x: number, y: number, rx: number, ry: number): Hit | null {
    const ox = Math.round(x);
    const oy = Math.round(y);
    const x0 = Math.max(0, Math.floor(ox - rx));
    const x1 = Math.min(view.width - patch.cols, Math.ceil(ox + rx));
    const y0 = Math.max(0, Math.floor(oy - ry));
    const y1 = Math.min(view.height - patch.rows, Math.ceil(oy + ry));
    if (x1 < x0 || y1 < y0) return null;
    const stride = rx > 4 ? Math.max(1, Math.round(patch.cols / 14)) : 1;
    let bestRank = Number.NEGATIVE_INFINITY;
    let bx = x0;
    let by = y0;
    for (let cy = y0; cy <= y1; cy += stride) {
        for (let cx = x0; cx <= x1; cx += stride) {
            // A slight preference for the expected place settles ties on repeated texture.
            const rank = correlate(view, patch, cx, cy) - 0.04 * Math.hypot((cx - ox) / rx, (cy - oy) / ry);
            if (rank > bestRank) {
                bestRank = rank;
                bx = cx;
                by = cy;
            }
        }
    }
    const reach = stride > 1 ? stride : 0;
    const cx = bx;
    const cy = by;
    let best = -1;
    for (let j = cy - reach; j <= cy + reach; j += 1) {
        for (let i = cx - reach; i <= cx + reach; i += 1) {
            const score = correlate(view, patch, i, j);
            if (score > best) {
                best = score;
                bx = i;
                by = j;
            }
        }
    }
    if (best <= -1) return null;
    const shift = (a: number, b: number) => (a > -1 && b > -1 ? parabola(a, best, b) : 0);
    const dx = shift(correlate(view, patch, bx - 1, by), correlate(view, patch, bx + 1, by));
    const dy = shift(correlate(view, patch, bx, by - 1), correlate(view, patch, bx, by + 1));
    return { x: bx + dx, y: by + dy, score: best };
}

/** Offset of the peak between three evenly spaced scores, in steps. */
function parabola(a: number, peak: number, b: number): number {
    const bend = a - 2 * peak + b;
    return bend < -1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - b)) / bend)) : 0;
}
