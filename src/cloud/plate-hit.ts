/** Displayed readings below this confidence still show the best guess, marked uncertain. */
export const PLATE_SURE_CONFIDENCE = 0.75;

/** Phone hit areas stay at least this large, even when the plate itself is smaller. */
export const PLATE_TAP_MIN_PX = 44;

const TIME_SLACK_SEC = 0.05;

/**
 * Beyond these limits the path between two samples is unknown. They match
 * MAX_BRIDGE_* in server/src/plates/history.ts, which keeps samples inside them.
 */
const MAX_BRIDGE_SEC = 2.5;
/** Distance between centers in widths of the larger box. */
const MAX_BRIDGE_SHIFT = 1.5;
const MAX_BRIDGE_GROWTH = 1.6;
/** Longest time one video frame stays on screen while the clock runs on. */
const MAX_FRAME_SEC = 0.1;

export interface PlateBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Position of a plate at `t` seconds of the original file. */
export interface PlateBoxSample extends PlateBox {
    t: number;
}

export interface PlaybackPlateReading {
    /** Present only in readings served to their owner. */
    id?: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number;
    endSec: number;
    box: PlateBox;
    /** Samples in time order. Absent for readings with one fixed box. */
    boxHistory?: PlateBoxSample[];
}

export interface FramePoint {
    x: number;
    y: number;
}

export interface ContainMap extends ContainGeometry {
    localX: number;
    localY: number;
}

export interface ContainGeometry {
    tileW: number;
    tileH: number;
    videoW: number;
    videoH: number;
    frameW: number;
    frameH: number;
    zoomScale?: number;
    zoomOffsetX?: number;
    zoomOffsetY?: number;
    flipHorizontal?: boolean;
    flipVertical?: boolean;
}

/**
 * Time of the frame on screen. The clock runs on while a frame is shown, and
 * a fast plate moves noticeably within that time. Without a fitting frame
 * time the clock stands in.
 */
export function shownPlateTime(clockSec: number, frameSec: number | null | undefined): number {
    if (frameSec == null || !Number.isFinite(frameSec)) return clockSec;
    const age = clockSec - frameSec;
    return age >= -0.001 && age <= MAX_FRAME_SEC ? frameSec : clockSec;
}

/** True when the stored reading covers the file time now on screen. */
export function readingCoversTime(reading: PlaybackPlateReading, timeSec: number): boolean {
    return timeSec + TIME_SLACK_SEC >= reading.startSec && timeSec - TIME_SLACK_SEC <= reading.endSec;
}

/** Readings on screen at `timeSec`, each with its box moved along its history. */
export function readingsAtTime(readings: readonly PlaybackPlateReading[], timeSec: number): PlaybackPlateReading[] {
    const live: PlaybackPlateReading[] = [];
    for (const reading of readings) {
        if (!readingCoversTime(reading, timeSec)) continue;
        const box = plateBoxAt(reading, timeSec);
        if (box) live.push(box === reading.box ? reading : { ...reading, box });
    }
    return live;
}

/**
 * Interpolates between the samples around `timeSec`. Null outside the history
 * and across a jump no plate plausibly makes in a straight line.
 */
export function plateBoxAt(reading: PlaybackPlateReading, timeSec: number): PlateBox | null {
    const history = reading.boxHistory;
    if (!Array.isArray(history) || history.length === 0) return reading.box;
    let low = 0;
    let high = history.length - 1;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (history[middle]!.t < timeSec) low = middle + 1;
        else high = middle;
    }
    const next = history[low]!;
    const previous = history[low - 1];
    if (!next || !isUsableBox(next)) return reading.box;
    if (!previous || !isUsableBox(previous) || timeSec >= next.t) return boxNear(next, timeSec);
    if (!canBridge(previous, next)) {
        return boxNear(timeSec - previous.t < next.t - timeSec ? previous : next, timeSec);
    }
    const share = (timeSec - previous.t) / (next.t - previous.t);
    const mix = (from: number, to: number) => from + (to - from) * share;
    return {
        x: mix(previous.x, next.x),
        y: mix(previous.y, next.y),
        w: mix(previous.w, next.w),
        h: mix(previous.h, next.h),
    };
}

function boxNear(sample: PlateBoxSample, timeSec: number): PlateBox | null {
    return Math.abs(timeSec - sample.t) <= TIME_SLACK_SEC
        ? { x: sample.x, y: sample.y, w: sample.w, h: sample.h }
        : null;
}

function canBridge(a: PlateBoxSample, b: PlateBoxSample): boolean {
    const wider = Math.max(a.w, b.w);
    const shift = Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2)) / wider;
    return b.t - a.t <= MAX_BRIDGE_SEC && shift <= MAX_BRIDGE_SHIFT && wider / Math.min(a.w, b.w) <= MAX_BRIDGE_GROWTH;
}

export function plateIsUncertain(reading: PlaybackPlateReading): boolean {
    return !(reading.confidence >= PLATE_SURE_CONFIDENCE);
}

/**
 * Maps a pointer in tile or player pixels onto original-frame pixels.
 * Zoom uses the editor transform `translate(offset) scale(scale)` with origin 0 0.
 */
export function framePointFromContain(input: ContainMap): FramePoint | null {
    const view = viewOf(input);
    if (!view) return null;
    const { disp, scale, offsetX, offsetY } = view;
    const unzoomedX = (input.localX - offsetX) / scale;
    const unzoomedY = (input.localY - offsetY) / scale;
    if (unzoomedX < disp.x || unzoomedY < disp.y || unzoomedX > disp.x + disp.w || unzoomedY > disp.y + disp.h) {
        return null;
    }
    let nx = (unzoomedX - disp.x) / disp.w;
    let ny = (unzoomedY - disp.y) / disp.h;
    if (input.flipHorizontal) nx = 1 - nx;
    if (input.flipVertical) ny = 1 - ny;
    return { x: nx * input.frameW, y: ny * input.frameH };
}

/** Inverse of `framePointFromContain`: where a plate box lands in tile pixels. */
export function tileBoxFromFrame(input: ContainGeometry, box: PlateBox): PlateBox | null {
    const view = viewOf(input);
    if (!view) return null;
    const { disp, scale, offsetX, offsetY } = view;
    let nx = box.x / input.frameW;
    let ny = box.y / input.frameH;
    const nw = box.w / input.frameW;
    const nh = box.h / input.frameH;
    if (input.flipHorizontal) nx = 1 - nx - nw;
    if (input.flipVertical) ny = 1 - ny - nh;
    return {
        x: offsetX + (disp.x + nx * disp.w) * scale,
        y: offsetY + (disp.y + ny * disp.h) * scale,
        w: nw * disp.w * scale,
        h: nh * disp.h * scale,
    };
}

/** True when the reading has a usable position in the frame. */
export function hasPlateLocation(reading: PlaybackPlateReading): boolean {
    return isUsableBox(reading.box);
}

function isUsableBox({ x, y, w, h }: PlateBox): boolean {
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
}

function viewOf(input: ContainGeometry): { disp: PlateBox; scale: number; offsetX: number; offsetY: number } | null {
    if (!(input.tileW > 0) || !(input.tileH > 0) || !(input.videoW > 0) || !(input.videoH > 0)) return null;
    if (!(input.frameW > 0) || !(input.frameH > 0)) return null;
    return {
        disp: containSize(input.videoW / input.videoH, input.tileW, input.tileH),
        scale: input.zoomScale && input.zoomScale > 0 ? input.zoomScale : 1,
        offsetX: input.zoomOffsetX ?? 0,
        offsetY: input.zoomOffsetY ?? 0,
    };
}

/** CSS pixels of one original-frame pixel after contain-fit and zoom. */
export function framePixelCssSize(input: ContainGeometry): number {
    if (!(input.tileW > 0) || !(input.tileH > 0) || !(input.videoW > 0) || !(input.videoH > 0)) return 1;
    if (!(input.frameW > 0)) return 1;
    const disp = containSize(input.videoW / input.videoH, input.tileW, input.tileH);
    const scale = input.zoomScale && input.zoomScale > 0 ? input.zoomScale : 1;
    return (disp.w / input.frameW) * scale;
}

/**
 * Hits the plate under the pointer. A contained box wins over a neighbour whose
 * tap padding overlaps; otherwise the closest padded box wins.
 */
export function hitPlateReading(
    readings: readonly PlaybackPlateReading[],
    point: FramePoint,
    padFor: (reading: PlaybackPlateReading) => number,
): PlaybackPlateReading | null {
    let contained: PlaybackPlateReading | null = null;
    let containedArea = Number.POSITIVE_INFINITY;
    let padded: PlaybackPlateReading | null = null;
    let paddedDist = Number.POSITIVE_INFINITY;
    for (const reading of readings) {
        if (contains(reading.box, point, 0)) {
            const area = reading.box.w * reading.box.h;
            if (area < containedArea) {
                contained = reading;
                containedArea = area;
            }
            continue;
        }
        if (!contains(reading.box, point, padFor(reading))) continue;
        const dist = centerDist(reading.box, point);
        if (dist < paddedDist) {
            padded = reading;
            paddedDist = dist;
        }
    }
    return contained ?? padded;
}

/** Width of the line drawn just outside a plate box. */
const OUTLINE_PX = 3;

/** Hits an outlined plate. A finger gets the larger tap area, a mouse only the box and its line. */
export function hitPlateOutline(
    readings: readonly PlaybackPlateReading[],
    timeSec: number,
    geometry: ContainGeometry,
    local: FramePoint,
    isTouch: boolean,
): PlaybackPlateReading | null {
    if (local.x < 0 || local.y < 0 || local.x > geometry.tileW || local.y > geometry.tileH) return null;
    const point = framePointFromContain({ ...geometry, localX: local.x, localY: local.y });
    if (!point) return null;
    const css = framePixelCssSize(geometry);
    const line = OUTLINE_PX / Math.max(css, 1e-6);
    return hitPlateReading(readingsAtTime(readings, timeSec).filter(hasPlateLocation), point, (reading) =>
        isTouch ? Math.max(line, tapPadFramePx(css, reading.box)) : line,
    );
}

export function tapPadFramePx(cssPerFramePx: number, box: PlateBox): number {
    const minFrame = PLATE_TAP_MIN_PX / Math.max(cssPerFramePx, 1e-6);
    const extraW = Math.max(0, minFrame - box.w) / 2;
    const extraH = Math.max(0, minFrame - box.h) / 2;
    return Math.max(extraW, extraH);
}

function containSize(aspect: number, tw: number, th: number): PlateBox {
    const tileAspect = tw / Math.max(1, th);
    if (aspect >= tileAspect) {
        const w = tw;
        const h = tw / aspect;
        return { x: 0, y: (th - h) / 2, w, h };
    }
    const h = th;
    const w = th * aspect;
    return { x: (tw - w) / 2, y: 0, w, h };
}

function contains(box: PlateBox, point: FramePoint, pad: number): boolean {
    return (
        point.x >= box.x - pad &&
        point.x <= box.x + box.w + pad &&
        point.y >= box.y - pad &&
        point.y <= box.y + box.h + pad
    );
}

function centerDist(box: PlateBox, point: FramePoint): number {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    return (point.x - cx) ** 2 + (point.y - cy) ** 2;
}
