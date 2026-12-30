// The toggles for solid lines, turn signals and lane change paths in the
// options of the video analysis.

import {
    type AnalysisColorKey,
    type AnalysisSettings,
    MANEUVER_KINDS,
    MANEUVER_TOGGLES,
    type ManeuverKind,
} from "../video-analysis/settings.js";
import { type CloudKey, ct } from "./copy.js";

const LABELS: Record<ManeuverKind, CloudKey> = {
    solidLines: "analysisSolidLines",
    turnSignals: "analysisTurnSignals",
    laneChanges: "analysisLaneChanges",
};

/** The row builders of the options panel. */
export interface OptionRows {
    checkRow(
        name: string,
        label: string,
        read: (settings: AnalysisSettings) => boolean,
        write: (draft: AnalysisSettings, isOn: boolean) => void,
        color?: AnalysisColorKey,
    ): HTMLElement;
    colorInput(key: AnalysisColorKey, label: string): HTMLInputElement;
    markEmpty(row: HTMLElement): void;
}

/** One toggle per kind of hint. `found` holds the kinds that occur in the open recordings. */
export function maneuverRows(found: ReadonlySet<ManeuverKind>, rows: OptionRows): HTMLElement[] {
    return MANEUVER_KINDS.map((kind) => {
        const toggle = MANEUVER_TOGGLES[kind];
        const row = rows.checkRow(
            toggle,
            ct(LABELS[kind]),
            (settings) => settings[toggle],
            (draft, isOn) => {
                draft[toggle] = isOn;
            },
            kind,
        );
        if (kind === "solidLines") {
            row.append(rows.colorInput("solidLineWarning", ct("analysisSolidLineWarning")));
        }
        if (!found.has(kind)) rows.markEmpty(row);
        return row;
    });
}
