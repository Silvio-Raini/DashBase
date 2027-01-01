// Looks up what the analysis shows at any moment of a recording.

import { upperBoundBy } from "../sorted-search.js";
import type {
    AnalysisBox,
    AnalysisFrame,
    AnalysisPoint,
    DetectedObject,
    ConstructionLine,
    LaneChange,
    MarkingGeometry,
    RoadGeometry,
    SolidLine,
    TurnSignal,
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
        ...(before.solidLines || after.solidLines
            ? { solidLines: mix(before.solidLines ?? [], after.solidLines ?? [], share, mixSolidLine(share)) }
            : {}),
        ...(before.turnSignals || after.turnSignals ? { turnSignals: mixTurnSignals(before, after, share) } : {}),
        ...mixMarkings(before, after, share),
    };
}

function mixMarkings(
    before: AnalysisFrame,
    after: AnalysisFrame,
    share: number,
): Pick<AnalysisFrame, "stopLines" | "yieldLines" | "constructionLines"> {
    const blend = <T extends MarkingGeometry>(a: T, b: T, near: T): T =>
        a.shape !== b.shape
            ? near
            : {
                  ...near,
                  points: mixPoints(a.points, b.points, share),
                  confidence: lerp(a.confidence, b.confidence, share),
              };
    const blendConstruction = (a: ConstructionLine, b: ConstructionLine, near: ConstructionLine) => ({
        ...blend(a, b, near),
        ...(a.conflictZone && b.conflictZone ? { conflictZone: mixPoints(a.conflictZone, b.conflictZone, share) } : {}),
    });
    return {
        ...(before.stopLines || after.stopLines
            ? { stopLines: mix(before.stopLines ?? [], after.stopLines ?? [], share, blend) }
            : {}),
        ...(before.yieldLines || after.yieldLines
            ? { yieldLines: mix(before.yieldLines ?? [], after.yieldLines ?? [], share, blend) }
            : {}),
        ...(before.constructionLines || after.constructionLines
            ? {
                  constructionLines: mix(
                      before.constructionLines ?? [],
                      after.constructionLines ?? [],
                      share,
                      blendConstruction,
                  ),
              }
            : {}),
    };
}

function mixBox(a: AnalysisBox, b: AnalysisBox, share: number): AnalysisBox {
    const at = (i: 0 | 1 | 2 | 3) => lerp(a[i], b[i], share);
    return [at(0), at(1), at(2), at(3)];
}

function mixPoints(a: readonly AnalysisPoint[], b: readonly AnalysisPoint[], share: number): readonly AnalysisPoint[] {
    if (a.length !== b.length) return share < 0.5 ? a : b;
    return a.map(([x, y], i): AnalysisPoint => [lerp(x, b[i]![0], share), lerp(y, b[i]![1], share)]);
}

function mixObjects<T extends DetectedObject>(before: readonly T[], after: readonly T[], share: number): T[] {
    return mix(before, after, share, (a, b, near) => ({
        ...near,
        box: mixBox(a.box, b.box, share),
        confidence: lerp(a.confidence, b.confidence, share),
    }));
}

function mixArea(
    before: readonly AnalysisPoint[] | undefined,
    after: readonly AnalysisPoint[] | undefined,
    share: number,
): readonly AnalysisPoint[] | undefined {
    if (before && after) return mixPoints(before, after, share);
    return share < 0.5 ? before : after;
}

function mixGeometry<T extends RoadGeometry>(before: readonly T[], after: readonly T[], share: number): T[] {
    return mix(before, after, share, (a, b, near) => {
        if (a.points.length !== b.points.length || a.shape !== b.shape) return near;
        return { ...near, points: mixPoints(a.points, b.points, share) };
    });
}

function mixSolidLine(share: number) {
    return (a: SolidLine, b: SolidLine, near: SolidLine): SolidLine => ({
        ...near,
        points: mixPoints(a.points, b.points, share),
        ...(a.crossingBox && b.crossingBox ? { crossingBox: mixBox(a.crossingBox, b.crossingBox, share) } : {}),
    });
}

function mixLaneChange(a: LaneChange, b: LaneChange, near: LaneChange, share: number): LaneChange {
    if (a.targetLaneDirection !== b.targetLaneDirection) return near;
    return {
        targetLaneDirection: near.targetLaneDirection,
        pathPoints: mixPoints(a.pathPoints, b.pathPoints, share),
        targetZone: mixPoints(a.targetZone, b.targetZone, share),
    };
}

function mixTurnSignals(before: AnalysisFrame, after: AnalysisFrame, share: number): TurnSignal[] {
    const mixed = mix(before.turnSignals ?? [], after.turnSignals ?? [], share, (a, b, near) => ({
        ...near,
        vehicleBox: mixBox(a.vehicleBox, b.vehicleBox, share),
        blinkerBox: mixBox(a.blinkerBox, b.blinkerBox, share),
        confidence: lerp(a.confidence, b.confidence, share),
        ...(a.laneChange && b.laneChange && near.laneChange
            ? { laneChange: mixLaneChange(a.laneChange, b.laneChange, near.laneChange, share) }
            : {}),
    }));
    // A signal that begins or ends between the samples still rides on its vehicle.
    const [near, other, toward] = share < 0.5 ? [before, after, share] : [after, before, 1 - share];
    return mixed.map((signal) => {
        if (other.turnSignals?.some((o) => o.id === signal.id)) return signal;
        const from = near.vehicles.find((v) => v.id === signal.vehicleId)?.box;
        const to = other.vehicles.find((v) => v.id === signal.vehicleId)?.box;
        return from && to ? carried(signal, from, mixBox(from, to, toward)) : signal;
    });
}

function carried(signal: TurnSignal, from: AnalysisBox, to: AnalysisBox): TurnSignal {
    const sx = to[2] / from[2];
    const sy = to[3] / from[3];
    const point = ([x, y]: AnalysisPoint): AnalysisPoint => [to[0] + (x - from[0]) * sx, to[1] + (y - from[1]) * sy];
    const box = ([x, y, w, h]: AnalysisBox): AnalysisBox => [...point([x, y]), w * sx, h * sy];
    const change = signal.laneChange;
    return {
        ...signal,
        vehicleBox: box(signal.vehicleBox),
        blinkerBox: box(signal.blinkerBox),
        ...(change
            ? {
                  laneChange: {
                      ...change,
                      pathPoints: change.pathPoints.map(point),
                      targetZone: change.targetZone.map(point),
                  },
              }
            : {}),
    };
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
