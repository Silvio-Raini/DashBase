// Which kinds of road markings are drawn, and the colors they use.

import { type AnalysisFrame, MARKING_KINDS, type MarkingKind } from "./types.js";

export const MARKING_TOGGLES = {
    stopLines: "showStopLines",
    yieldLines: "showYieldLines",
    constructionLines: "showConstructionLines",
} as const satisfies Record<MarkingKind, string>;
export type MarkingToggle = (typeof MARKING_TOGGLES)[MarkingKind];

export type MarkingSettings = Record<MarkingToggle, boolean>;

/** Each kind's color, and the one of a yield line in conflict. */
export const MARKING_COLOR_KEYS = [...MARKING_KINDS, "yieldLineViolation"] as const;
export type MarkingColorKey = (typeof MARKING_COLOR_KEYS)[number];

export type MarkingFrame = Pick<AnalysisFrame, MarkingKind>;

export function defaultMarkingSettings(): MarkingSettings {
    return { showStopLines: true, showYieldLines: true, showConstructionLines: true };
}

export function hasMarkings(frame: MarkingFrame): boolean {
    return MARKING_KINDS.some((kind) => (frame[kind]?.length ?? 0) > 0);
}

/** The markings of `frame` whose kind is switched on. */
export function visibleMarkings(frame: MarkingFrame, settings: MarkingSettings): MarkingFrame {
    const shown: MarkingFrame = {};
    const keep = <K extends MarkingKind>(kind: K): void => {
        const lines = frame[kind];
        if (lines && lines.length > 0 && settings[MARKING_TOGGLES[kind]]) shown[kind] = lines;
    };
    for (const kind of MARKING_KINDS) keep(kind);
    return shown;
}

/** `frame` without its markings, for a view that draws them on a layer of their own. */
export function withoutMarkings(frame: AnalysisFrame): AnalysisFrame {
    if (!hasMarkings(frame)) return frame;
    const { stopLines: _, yieldLines: __, constructionLines: ___, ...rest } = frame;
    return rest;
}
