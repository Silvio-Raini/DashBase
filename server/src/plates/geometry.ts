export interface RawDetection {
    x: number;
    y: number;
    w: number;
    h: number;
    score: number;
}

export interface TileRect {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
}

export interface LetterboxMap {
    scale: number;
    dx: number;
    dy: number;
}

/** Frames up to this span need no tiles: a readable plate stays large enough. */
const SINGLE_PASS_SPAN_PX = 1280;
const MAX_TILE_SPAN_PX = 2160;
const MIN_TILE_OVERLAP = 0.15;
const MAX_SAMPLES_PER_AXIS = 4;
export const PLATE_SCORE_MIN = 0.25;
export const PLATE_DEDUPE_IOU = 0.4;
export const PLATE_INPUT_SIZE = 640;

/**
 * The whole frame first, which finds large plates that tile edges cut, then
 * overlapping square tiles for small ones.
 */
export function tileRects(frameW: number, frameH: number): TileRect[] {
    const full = { sx: 0, sy: 0, sw: frameW, sh: frameH };
    const span = Math.max(frameW, frameH);
    if (!(span > SINGLE_PASS_SPAN_PX)) return [full];
    const side = Math.max(SINGLE_PASS_SPAN_PX * 0.75, Math.min(MAX_TILE_SPAN_PX, Math.min(frameW, frameH)));
    const tw = Math.min(frameW, side);
    const th = Math.min(frameH, side);
    const out = [full];
    for (const sy of offsets(frameH, th)) {
        for (const sx of offsets(frameW, tw)) out.push({ sx, sy, sw: tw, sh: th });
    }
    return out;
}

function offsets(span: number, size: number): number[] {
    if (size >= span) return [0];
    const count = Math.ceil((span - size) / (size * (1 - MIN_TILE_OVERLAP))) + 1;
    return Array.from({ length: count }, (_, i) => Math.round((i * (span - size)) / (count - 1)));
}

/**
 * Letterbox RGB into a square CHW float tensor, YOLO-centered on gray 114.
 * Shrinking averages several samples per pixel; nearest sampling makes the
 * detector miss large plates.
 */
export function letterboxRgb(
    rgb: Uint8Array,
    frameW: number,
    frameH: number,
    tile: TileRect,
    size: number,
    target: Float32Array,
): LetterboxMap {
    const scale = Math.min(size / tile.sw, size / tile.sh);
    const dw = Math.round(tile.sw * scale);
    const dh = Math.round(tile.sh * scale);
    const dx = Math.trunc((size - dw) / 2);
    const dy = Math.trunc((size - dh) / 2);
    const taps = Math.max(1, Math.min(MAX_SAMPLES_PER_AXIS, Math.round(1 / scale)));
    const weight = 1 / (255 * taps * taps);
    const plane = size * size;
    const columns = sampleOffsets(tile.sx, dw, scale, taps, frameW);
    const rows = sampleOffsets(tile.sy, dh, scale, taps, frameH);
    target.fill(114 / 255);
    for (let y = 0; y < dh; y++) {
        for (let x = 0; x < dw; x++) {
            let r = 0;
            let g = 0;
            let b = 0;
            for (let j = 0; j < taps; j++) {
                const row = rows[y * taps + j]! * frameW;
                for (let i = 0; i < taps; i++) {
                    const src = (row + columns[x * taps + i]!) * 3;
                    r += rgb[src]!;
                    g += rgb[src + 1]!;
                    b += rgb[src + 2]!;
                }
            }
            const dst = (y + dy) * size + (x + dx);
            target[dst] = r * weight;
            target[plane + dst] = g * weight;
            target[2 * plane + dst] = b * weight;
        }
    }
    return { scale, dx, dy };
}

function sampleOffsets(start: number, count: number, scale: number, taps: number, limit: number): Int32Array {
    const out = new Int32Array(count * taps);
    for (let i = 0; i < count; i++) {
        for (let t = 0; t < taps; t++) {
            const at = Math.floor(start + (i + (t + 0.5) / taps) / scale);
            out[i * taps + t] = Math.min(limit - 1, Math.max(0, at));
        }
    }
    return out;
}

export function collectYolo5Detections(
    data: ArrayLike<number>,
    dims: readonly number[],
    lb: LetterboxMap,
    tile: TileRect,
    scoreMin: number,
    detections: RawDetection[],
): void {
    const n = dims[2]!;
    for (let i = 0; i < n; i++) {
        const score = data[4 * n + i]!;
        if (!(score >= scoreMin)) continue;
        const cx = data[i]!;
        const cy = data[n + i]!;
        const w = data[2 * n + i]!;
        const h = data[3 * n + i]!;
        detections.push({
            x: (cx - w / 2 - lb.dx) / lb.scale + tile.sx,
            y: (cy - h / 2 - lb.dy) / lb.scale + tile.sy,
            w: w / lb.scale,
            h: h / lb.scale,
            score,
        });
    }
}

export function iouOf(a: Omit<RawDetection, "score">, b: Omit<RawDetection, "score">): number {
    const inter = intersection(a, b);
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
}

function intersection(a: Omit<RawDetection, "score">, b: Omit<RawDetection, "score">): number {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.w, b.x + b.w);
    const bottom = Math.min(a.y + a.h, b.y + b.h);
    return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function compareDetections(a: RawDetection, b: RawDetection): number {
    return b.score - a.score || a.x - b.x || a.y - b.y || a.w - b.w || a.h - b.h;
}

/** Keeps the strongest box of each plate. A fragment cut by a tile edge counts as the same plate. */
export function suppressOverlaps(detections: readonly RawDetection[], iouThreshold: number): RawDetection[] {
    const kept: RawDetection[] = [];
    for (const detection of [...detections].sort(compareDetections)) {
        const index = kept.findIndex((box) => isSamePlate(box, detection, iouThreshold));
        if (index < 0) {
            kept.push({ ...detection });
            continue;
        }
        const box = kept[index]!;
        // A fragment can outscore the whole plate; the reader needs all of it.
        if (detection.w > box.w * 1.25 && intersection(box, detection) > 0.8 * box.w * box.h) {
            kept[index] = { ...detection, score: box.score };
        }
    }
    return kept;
}

function isSamePlate(a: RawDetection, b: RawDetection, iouThreshold: number): boolean {
    if (iouOf(a, b) > iouThreshold) return true;
    const smaller = Math.min(a.w * a.h, b.w * b.h);
    return smaller > 0 && intersection(a, b) > 0.7 * smaller;
}
