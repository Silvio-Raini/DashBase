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

const TILE_NATIVE_SPAN_PX = 1280;
export const TILE_OVERLAP_FRAC = 0.1;
export const PLATE_SCORE_MIN = 0.25;
export const PLATE_DEDUPE_IOU = 0.5;
export const PLATE_INPUT_SIZE = 640;

export function tileGridSize(frameW: number, frameH: number): number {
    const span = Math.max(frameW, frameH);
    if (!(span > 0) || !Number.isFinite(span)) return 1;
    return Math.max(1, Math.ceil(span / TILE_NATIVE_SPAN_PX));
}

export function tileRects(frameW: number, frameH: number): TileRect[] {
    const n = tileGridSize(frameW, frameH);
    const tw = frameW / n;
    const th = frameH / n;
    const ox = Math.round(tw * TILE_OVERLAP_FRAC);
    const oy = Math.round(th * TILE_OVERLAP_FRAC);
    const out: TileRect[] = [];
    for (let ty = 0; ty < n; ty++) {
        for (let tx = 0; tx < n; tx++) {
            const sx = Math.max(0, tx * tw - ox);
            const sy = Math.max(0, ty * th - oy);
            out.push({
                sx,
                sy,
                sw: Math.min(frameW - sx, tw + 2 * ox),
                sh: Math.min(frameH - sy, th + 2 * oy),
            });
        }
    }
    return out;
}

/** Letterbox RGB into a square CHW float tensor, YOLO-centered on gray 114. */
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
    target.fill(114 / 255);
    for (let y = 0; y < dh; y++) {
        const sy = Math.min(frameH - 1, Math.max(0, Math.floor(tile.sy + y / scale)));
        for (let x = 0; x < dw; x++) {
            const sx = Math.min(frameW - 1, Math.max(0, Math.floor(tile.sx + x / scale)));
            const src = (sy * frameW + sx) * 3;
            const dst = (y + dy) * size + (x + dx);
            target[dst] = rgb[src]! / 255;
            target[size * size + dst] = rgb[src + 1]! / 255;
            target[2 * size * size + dst] = rgb[src + 2]! / 255;
        }
    }
    return { scale, dx, dy };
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

function iouOf(a: RawDetection, b: RawDetection): number {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.w, b.x + b.w);
    const bottom = Math.min(a.y + a.h, b.y + b.h);
    const inter = Math.max(0, right - left) * Math.max(0, bottom - top);
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
}

function compareDetections(a: RawDetection, b: RawDetection): number {
    return b.score - a.score || a.x - b.x || a.y - b.y || a.w - b.w || a.h - b.h;
}

export function suppressOverlaps(detections: readonly RawDetection[], iouThreshold: number): RawDetection[] {
    const sorted = [...detections].sort(compareDetections);
    const representatives: RawDetection[] = [];
    const kept: RawDetection[] = [];
    for (const detection of sorted) {
        const duplicate = representatives.findIndex((keptBox) => iouOf(keptBox, detection) > iouThreshold);
        if (duplicate < 0) {
            representatives.push(detection);
            kept.push({ ...detection });
            continue;
        }
        const envelope = kept[duplicate]!;
        const right = Math.max(envelope.x + envelope.w, detection.x + detection.w);
        const bottom = Math.max(envelope.y + envelope.h, detection.y + detection.h);
        envelope.x = Math.min(envelope.x, detection.x);
        envelope.y = Math.min(envelope.y, detection.y);
        envelope.w = right - envelope.x;
        envelope.h = bottom - envelope.y;
    }
    return kept;
}
