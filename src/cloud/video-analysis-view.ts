// Pure helpers of the video analysis overlay.

import type { FramePlacement } from "../video-analysis/draw.js";
import {
    ANALYSIS_CATEGORIES,
    type AnalysisCategory,
    type AnalysisFrame,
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
}

/** What occurs anywhere in these analyses. */
export function contentsOf(analyses: readonly VideoAnalysis[]): AnalysisContents {
    const contents: AnalysisContents = { categories: new Set(), vehicleTypes: new Set() };
    for (const { frames } of analyses) {
        for (const frame of frames) {
            for (const category of ANALYSIS_CATEGORIES) {
                if (frame[category].length > 0) contents.categories.add(category);
            }
            if (frame.drivableArea) contents.categories.add("lanes");
            for (const vehicle of frame.vehicles) contents.vehicleTypes.add(vehicle.type);
        }
    }
    return contents;
}

/** Drawn categories with their counts, such as `vehicles:3 lanes:2`. */
export function describeFrame(frame: AnalysisFrame): string {
    return ANALYSIS_CATEGORIES.filter((category) => frame[category].length > 0)
        .map((category) => `${category}:${frame[category].length}`)
        .join(" ");
}
