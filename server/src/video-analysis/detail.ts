// Uses the full resolution of the original where small details matter.

import { iouOf } from "../plates/geometry.js";
import type { Detection } from "./detect.js";
import { overlapArea, type Rect, type RgbImage, resample, wholeOf } from "./image.js";

/** Longer side of the largest frames decoded; more adds cost and little detail. */
export const DETAIL_SIDE = 3840;
/** A closer look pays off once the original has about twice the pixels per side. */
const MIN_ZOOM_GAIN = 1.9;
const ZOOM_SHARE = 0.5;
const DEFAULT_HORIZON = 0.55;
/** Share of the closer look that lies above the horizon. */
const ABOVE_HORIZON = 0.7;
/** Larger objects, in shares of the closer look, are left to the look at the whole frame. */
const MAX_ZOOMED = 0.3;

/** The same moment in two sizes. */
export interface FrameView {
    /** For everything that looks at the whole frame. */
    image: RgbImage;
    /** For small details; `image` itself when the recording has no more. */
    detail: RgbImage;
    /** Maps a box of `image` onto `detail`. */
    inDetail: (box: Rect) => Rect;
}

export function viewOf(frame: RgbImage, work: { width: number; height: number }): FrameView {
    if (frame.width <= work.width) return { image: frame, detail: frame, inDetail: (box) => box };
    const image = { ...work, data: resample(frame, wholeOf(frame), work.width, work.height) };
    return { image, detail: frame, inDetail: (box) => rescale(box, frame, image) };
}

function rescale<T extends Rect>(box: T, to: Size, from: Size): T {
    const sx = to.width / from.width;
    const sy = to.height / from.height;
    return { ...box, x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy };
}

type Size = { width: number; height: number };

/**
 * The part of the detailed frame around the vanishing point, where distant
 * signs and lights are too small for a detector that sees the whole frame.
 */
export function zoomRegion({ image, detail }: FrameView, horizon: number | null): Rect | null {
    if (detail.width < image.width * MIN_ZOOM_GAIN) return null;
    const w = Math.round(detail.width * ZOOM_SHARE);
    const h = Math.round(detail.height * ZOOM_SHARE);
    const top = (horizon ?? DEFAULT_HORIZON) * detail.height - h * ABOVE_HORIZON;
    return {
        x: Math.round((detail.width - w) / 2),
        y: Math.round(Math.min(detail.height - h, Math.max(0, top))),
        w,
        h,
    };
}

/** Adds what the closer look found to the boxes of the whole frame, in pixels of `image`. */
export function addZoomed<K extends string>(
    whole: readonly Detection<K>[],
    zoomed: readonly Detection<K>[],
    region: Rect,
    { image, detail }: FrameView,
): Detection<K>[] {
    const out = [...whole];
    const edge = Math.max(2, region.w * 0.005);
    for (const d of zoomed) {
        if (d.w > region.w * MAX_ZOOMED || d.h > region.h * MAX_ZOOMED) continue;
        const isCut =
            (region.x > 0 && d.x < region.x + edge) ||
            (region.y > 0 && d.y < region.y + edge) ||
            (region.x + region.w < detail.width && d.x + d.w > region.x + region.w - edge) ||
            (region.y + region.h < detail.height && d.y + d.h > region.y + region.h - edge);
        if (isCut) continue;
        const box = rescale(d, image, detail);
        const same = out.findIndex((other) => isSameObject(other, box));
        if (same < 0) out.push(box);
        // The closer look outlines small objects more tightly.
        else out[same] = { ...box, kind: out[same]!.kind, score: Math.max(box.score, out[same]!.score) };
    }
    return out;
}

function isSameObject(a: Rect, b: Rect): boolean {
    if (iouOf(a, b) > 0.3) return true;
    const smaller = Math.min(a.w * a.h, b.w * b.h);
    const larger = Math.max(a.w * a.h, b.w * b.h);
    return larger < smaller * 4 && overlapArea(a, b) > smaller * 0.6;
}
