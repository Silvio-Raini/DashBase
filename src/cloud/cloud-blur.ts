// Blur zones drawn in the editor become fixed boxes for the server render job.
// A moving zone is sampled into short boxes that cover every position inside
// the step; over-covering is the safe direction for a privacy blur.

import { type BlurRegion, type BlurStyle, regionRectAt } from "../blur-regions.js";
import type { Channel } from "../parsers/types.js";
import type { CropRect } from "../transcode/compose.js";

export interface CloudBlurBox {
    startSec: number;
    endSec: number;
    x: number;
    y: number;
    w: number;
    h: number;
    style: BlurStyle;
}

const BOX_CAP = 200;
const STEPS_SEC = [0.25, 0.5, 1, 2, 4, 8];

/**
 * Boxes on the source recording's time axis for one channel inside the export
 * range. The cloud editor opens one capture, so content time equals file time.
 */
export function cloudBlurBoxes(
    regions: readonly BlurRegion[],
    channel: Channel,
    rangeStartSec: number,
    rangeEndSec: number,
): CloudBlurBox[] {
    const own = regions.filter((region) => region.channel === channel);
    if (own.length === 0 || !(rangeEndSec > rangeStartSec)) return [];
    for (const step of STEPS_SEC) {
        const boxes = own.flatMap((region) => regionBoxes(region, rangeStartSec, rangeEndSec, step));
        if (boxes.length <= BOX_CAP) return boxes;
    }
    // A very long moving zone: one box over its whole travel keeps it hidden.
    return own.flatMap((region) => regionBoxes(region, rangeStartSec, rangeEndSec, Number.POSITIVE_INFINITY));
}

function regionBoxes(region: BlurRegion, rangeStartSec: number, rangeEndSec: number, step: number): CloudBlurBox[] {
    const from = Math.max(region.startSec, rangeStartSec);
    const to = Math.min(region.endSec, rangeEndSec);
    if (!(to > from)) return [];
    const boxes: CloudBlurBox[] = [];
    for (let start = from; start < to; start += step) {
        const end = Math.min(to, start + step);
        const rect = coverOf(region, start, end, rangeStartSec);
        if (!rect) continue;
        const previous = boxes[boxes.length - 1];
        if (previous && previous.endSec >= start - 1e-6 && sameRect(previous, rect)) {
            previous.endSec = end;
            continue;
        }
        boxes.push({ startSec: start, endSec: end, ...rect, style: region.style });
    }
    return boxes;
}

/** Union of the zone's rects over [start, end], sampled at its keyframes and edges. */
function coverOf(
    region: BlurRegion,
    start: number,
    end: number,
    exportStartSec: number,
): { x: number; y: number; w: number; h: number } | null {
    const times = [start, end, ...region.keyframes.map((k) => k.contentSec).filter((t) => t > start && t < end)];
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const time of times) {
        const rect: CropRect | null = regionRectAt(region, time, exportStartSec);
        if (!rect) continue;
        left = Math.min(left, rect.xPct);
        top = Math.min(top, rect.yPct);
        right = Math.max(right, rect.xPct + rect.wPct);
        bottom = Math.max(bottom, rect.yPct + rect.hPct);
    }
    if (!Number.isFinite(left)) return null;
    return { x: left, y: top, w: right - left, h: bottom - top };
}

function sameRect(box: CloudBlurBox, rect: { x: number; y: number; w: number; h: number }): boolean {
    const eps = 1e-4;
    return (
        Math.abs(box.x - rect.x) < eps &&
        Math.abs(box.y - rect.y) < eps &&
        Math.abs(box.w - rect.w) < eps &&
        Math.abs(box.h - rect.h) < eps
    );
}
