// Looks up what the analysis shows at any moment of a recording.

import { upperBoundBy } from "../sorted-search.js";
import type {
    AnalysisBox,
    AnalysisFrame,
    AnalysisPoint,
    DetectedObject,
    RoadGeometry,
    VideoAnalysis,
} from "./types.js";

/** Wider gaps between samples are not bridged, however sparse the analysis is. */
const MAX_GAP_SEC = 3;
const MIN_GAP_SEC = 0.25;
/** Samples this many typical steps apart still belong together. */
const GAP_STEPS = 2.5;

export interface AnalysisTimeline {
    readonly width: number;
    readonly height: number;
    readonly frames: readonly AnalysisFrame[];
    /** Typical seconds between two samples. */
    readonly stepSec: number;
}

export function createTimeline(analysis: VideoAnalysis): AnalysisTimeline {
    const { frames } = analysis;
    const steps: number[] = [];
    for (let i = 1; i < frames.length; i += 1) steps.push(frames[i]!.t - frames[i - 1]!.t);
    steps.sort((a, b) => a - b);
    const fallback = analysis.fps > 0 ? 1 / analysis.fps : 0.5;
    return {
        width: analysis.width,
        height: analysis.height,
        frames,
        stepSec: Math.min(MAX_GAP_SEC, steps[steps.length >> 1] ?? fallback),
    };
}

/**
 * The analysis at `fileSec`, or null outside the sampled span. Objects found
 * in both surrounding samples move between them; the others follow the
 * nearer sample.
 */
export function frameAt(timeline: AnalysisTimeline, fileSec: number): AnalysisFrame | null {
    const { frames, stepSec } = timeline;
    if (frames.length === 0 || !Number.isFinite(fileSec)) return null;
    const index = upperBoundBy(frames, fileSec, (frame) => frame.t) - 1;
    const before = frames[index];
    const after = frames[index + 1];
    const hold = Math.max(stepSec, MIN_GAP_SEC);
    if (!before) return after && after.t - fileSec <= hold / 2 ? after : null;
    if (!after) return fileSec - before.t < hold ? before : null;
    const gap = after.t - before.t;
    if (gap > Math.min(MAX_GAP_SEC, Math.max(MIN_GAP_SEC, stepSec * GAP_STEPS))) {
        if (fileSec - before.t < hold) return before;
        return after.t - fileSec <= hold / 2 ? after : null;
    }
    const share = (fileSec - before.t) / gap;
    if (share === 0) return before;
    const drivableArea = mixArea(before.drivableArea, after.drivableArea, share);
    return {
        t: fileSec,
        pedestrians: mixObjects(before.pedestrians, after.pedestrians, share),
        cyclists: mixObjects(before.cyclists, after.cyclists, share),
        vehicles: mixObjects(before.vehicles, after.vehicles, share),
        trafficSigns: mixObjects(before.trafficSigns, after.trafficSigns, share),
        trafficLights: mixObjects(before.trafficLights, after.trafficLights, share),
        lanes: mixGeometry(before.lanes, after.lanes, share),
        ...(drivableArea ? { drivableArea } : {}),
        ...(before.roadMarkings || after.roadMarkings
            ? { roadMarkings: mixGeometry(before.roadMarkings ?? [], after.roadMarkings ?? [], share) }
            : {}),
    };
}

function mixObjects<T extends DetectedObject>(before: readonly T[], after: readonly T[], share: number): T[] {
    return mix(before, after, share, (a, b, near) => {
        const at = (i: 0 | 1 | 2 | 3) => lerp(a.box[i], b.box[i], share);
        const box: AnalysisBox = [at(0), at(1), at(2), at(3)];
        return { ...near, box, confidence: lerp(a.confidence, b.confidence, share) };
    });
}

function mixArea(
    before: readonly AnalysisPoint[] | undefined,
    after: readonly AnalysisPoint[] | undefined,
    share: number,
): readonly AnalysisPoint[] | undefined {
    if (before && after && before.length === after.length) {
        return before.map(([x, y], i): AnalysisPoint => [lerp(x, after[i]![0], share), lerp(y, after[i]![1], share)]);
    }
    return share < 0.5 ? before : after;
}

function mixGeometry<T extends RoadGeometry>(before: readonly T[], after: readonly T[], share: number): T[] {
    return mix(before, after, share, (a, b, near) => {
        if (a.points.length !== b.points.length || a.shape !== b.shape) return near;
        const points = a.points.map(
            ([x, y], i): AnalysisPoint => [lerp(x, b.points[i]![0], share), lerp(y, b.points[i]![1], share)],
        );
        return { ...near, points };
    });
}

function mix<T extends { id: string }>(
    before: readonly T[],
    after: readonly T[],
    share: number,
    blend: (a: T, b: T, near: T) => T,
): T[] {
    if (before.length === 0 && after.length === 0) return [];
    const isEarly = share < 0.5;
    const later = new Map(after.map((item) => [item.id, item]));
    const out: T[] = [];
    for (const a of before) {
        const b = later.get(a.id);
        if (b) {
            later.delete(a.id);
            out.push(blend(a, b, isEarly ? a : b));
        } else if (isEarly) out.push(a);
    }
    if (!isEarly) out.push(...later.values());
    return out;
}

function lerp(a: number, b: number, share: number): number {
    return a + (b - a) * share;
}
