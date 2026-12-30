/** Displayed readings below this confidence still show the best guess, marked uncertain. */
export const PLATE_SURE_CONFIDENCE = 0.75;

/** Phone hit areas stay at least this large, even when the plate itself is smaller. */
export const PLATE_TAP_MIN_PX = 44;

const TIME_SLACK_SEC = 0.05;

export interface PlateBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface PlaybackPlateReading {
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number;
    endSec: number;
    box: PlateBox;
}

export interface FramePoint {
    x: number;
    y: number;
}

export interface ContainMap {
    localX: number;
    localY: number;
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

/** True when the stored reading covers the file time now on screen. */
export function readingCoversTime(reading: PlaybackPlateReading, timeSec: number): boolean {
    return timeSec + TIME_SLACK_SEC >= reading.startSec && timeSec - TIME_SLACK_SEC <= reading.endSec;
}

export function readingsAtTime(readings: readonly PlaybackPlateReading[], timeSec: number): PlaybackPlateReading[] {
    return readings.filter((reading) => readingCoversTime(reading, timeSec));
}

export function plateIsUncertain(reading: PlaybackPlateReading): boolean {
    return !(reading.confidence >= PLATE_SURE_CONFIDENCE);
}

/**
 * Maps a pointer in tile or player pixels onto original-frame pixels.
 * Zoom uses the editor transform `translate(offset) scale(scale)` with origin 0 0.
 */
export function framePointFromContain(input: ContainMap): FramePoint | null {
    if (!(input.tileW > 0) || !(input.tileH > 0) || !(input.videoW > 0) || !(input.videoH > 0)) return null;
    if (!(input.frameW > 0) || !(input.frameH > 0)) return null;
    const scale = input.zoomScale && input.zoomScale > 0 ? input.zoomScale : 1;
    const unzoomedX = (input.localX - (input.zoomOffsetX ?? 0)) / scale;
    const unzoomedY = (input.localY - (input.zoomOffsetY ?? 0)) / scale;
    const disp = containSize(input.videoW / input.videoH, input.tileW, input.tileH);
    if (unzoomedX < disp.x || unzoomedY < disp.y || unzoomedX > disp.x + disp.w || unzoomedY > disp.y + disp.h) {
        return null;
    }
    let nx = (unzoomedX - disp.x) / disp.w;
    let ny = (unzoomedY - disp.y) / disp.h;
    if (input.flipHorizontal) nx = 1 - nx;
    if (input.flipVertical) ny = 1 - ny;
    return { x: nx * input.frameW, y: ny * input.frameH };
}

/** CSS pixels of one original-frame pixel after contain-fit and zoom. */
export function framePixelCssSize(input: Omit<ContainMap, "localX" | "localY">): number {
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

export function tapPadFramePx(cssPerFramePx: number, box: PlateBox): number {
    const minFrame = PLATE_TAP_MIN_PX / Math.max(cssPerFramePx, 1e-6);
    const extraW = Math.max(0, minFrame - box.w) / 2;
    const extraH = Math.max(0, minFrame - box.h) / 2;
    return Math.max(extraW, extraH);
}

function containSize(aspect: number, tw: number, th: number): { x: number; y: number; w: number; h: number } {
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
