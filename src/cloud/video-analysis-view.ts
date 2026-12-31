// Pure helpers of the video analysis overlay.

import type { FramePlacement } from "../video-analysis/draw.js";
import {
    type AnalysisSettings,
    defaultAnalysisSettings,
    MANEUVER_KINDS,
    type ManeuverKind,
    shownManeuvers,
} from "../video-analysis/settings.js";
import {
    ANALYSIS_CATEGORIES,
    type AnalysisCategory,
    type AnalysisFrame,
    MARKING_KINDS,
    type MarkingKind,
    type VehicleType,
    type VideoAnalysis,
} from "../video-analysis/types.js";
import { type ContainGeometry, tileBoxFromFrame } from "./plate-hit.js";

/** Where the frame of `geometry` lies on the tile, in CSS pixels. */
export function framePlacement(geometry: ContainGeometry): FramePlacement | null {
    const whole = tileBoxFromFrame(geometry, { x: 0, y: 0, w: geometry.frameW, h: geometry.frameH });
    if (!whole) return null;
    const scaleX = whole.w / geometry.frameW;
    const scaleY = whole.h / geometry.frameH;
    return {
        x: geometry.flipHorizontal ? whole.x + whole.w : whole.x,
        y: geometry.flipVertical ? whole.y + whole.h : whole.y,
        scaleX: geometry.flipHorizontal ? -scaleX : scaleX,
        scaleY: geometry.flipVertical ? -scaleY : scaleY,
        width: geometry.frameW,
        height: geometry.frameH,
    };
}

export interface AnalysisContents {
    categories: Set<AnalysisCategory>;
    vehicleTypes: Set<VehicleType>;
    hasDrivableArea?: boolean;
    maneuvers?: Set<ManeuverKind>;
    markings?: Set<MarkingKind>;
}

/** What occurs anywhere in these analyses. */
export function contentsOf(analyses: readonly VideoAnalysis[]): AnalysisContents {
    const maneuvers = new Set<ManeuverKind>();
    const everything = defaultAnalysisSettings();
    const markings = new Set<MarkingKind>();
    const contents: AnalysisContents = { categories: new Set(), vehicleTypes: new Set(), maneuvers, markings };
    for (const { frames } of analyses) {
        for (const frame of frames) {
            for (const category of ANALYSIS_CATEGORIES) {
                if (frame[category].length > 0) contents.categories.add(category);
            }
            if (frame.drivableArea) contents.hasDrivableArea = true;
            for (const vehicle of frame.vehicles) contents.vehicleTypes.add(vehicle.type);
            for (const kind of MARKING_KINDS) if ((frame[kind]?.length ?? 0) > 0) markings.add(kind);
            if (!frame.solidLines && !frame.turnSignals) continue;
            const found = shownManeuvers(frame, everything);
            for (const kind of MANEUVER_KINDS) if (found[kind] > 0) maneuvers.add(kind);
        }
    }
    return contents;
}

/** Drawn categories with their counts, such as `vehicles:3 lanes:2`. Maneuver hints count under `settings`. */
export function describeFrame(frame: AnalysisFrame, settings?: AnalysisSettings): string {
    const counts: [string, number][] = ANALYSIS_CATEGORIES.map((category) => [category, frame[category].length]);
    if (frame.drivableArea) counts.push(["drivableArea", 1]);
    if (settings) {
        const shown = shownManeuvers(frame, settings);
        for (const kind of MANEUVER_KINDS) counts.push([kind, shown[kind]]);
    }
    return summary(counts);
}

/** Drawn road markings with their counts, such as `stopLines:1`. */
export function describeMarkings(frame: AnalysisFrame): string {
    return summary(MARKING_KINDS.map((kind) => [kind, frame[kind]?.length ?? 0]));
}

function summary(counts: [string, number][]): string {
    return counts
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name}:${count}`)
        .join(" ");
}
