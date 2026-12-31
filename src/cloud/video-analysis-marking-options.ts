// The toggles for stop, yield and construction lines in the options of the
// video analysis.

import { MARKING_TOGGLES } from "../video-analysis/marking-settings.js";
import { MARKING_KINDS, type MarkingKind } from "../video-analysis/types.js";
import { type CloudKey, ct } from "./copy.js";
import type { OptionRows } from "./video-analysis-maneuver-options.js";

const LABELS: Record<MarkingKind, CloudKey> = {
    stopLines: "analysisStopLines",
    yieldLines: "analysisYieldLines",
    constructionLines: "analysisConstructionLines",
};

/** One toggle per kind of marking. `found` holds the kinds that occur in the open recordings. */
export function markingRows(found: ReadonlySet<MarkingKind>, rows: OptionRows): HTMLElement[] {
    return MARKING_KINDS.map((kind) => {
        const toggle = MARKING_TOGGLES[kind];
        const row = rows.checkRow(
            toggle,
            ct(LABELS[kind]),
            (settings) => settings[toggle],
            (draft, isOn) => {
                draft[toggle] = isOn;
            },
            kind,
        );
        if (kind === "yieldLines") {
            row.append(rows.colorInput("yieldLineViolation", ct("analysisYieldLineViolation")));
        }
        if (!found.has(kind)) rows.markEmpty(row);
        return row;
    });
}
