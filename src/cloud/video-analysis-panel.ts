// The options of the video analysis: which categories and vehicle types are
// drawn, in which colors, and whether the distance line, the plate outlines
// and the drivable area are shown.

import { t } from "../i18n/index.js";
import type { I18nKey } from "../i18n/keys.js";
import { initPlayerPopoverPosition } from "../ui/player-popover.js";
import { createPopover } from "../ui/popover-lifecycle.js";
import { type AnalysisColorKey, type AnalysisSettings, CATEGORY_TOGGLES } from "../video-analysis/settings.js";
import {
    ANALYSIS_CATEGORIES,
    type AnalysisCategory,
    LANE_DIRECTIONS,
    type LaneDirection,
    VEHICLE_TYPES,
    type VehicleType,
} from "../video-analysis/types.js";
import { ct } from "./copy.js";
import { el, ICONS, lucide } from "./elements.js";
import { isAnalysisShown, subscribeAnalysis } from "./video-analysis.js";
import { maneuverRows } from "./video-analysis-maneuver-options.js";
import { markingRows } from "./video-analysis-marking-options.js";
import {
    analysisPaint,
    analysisSettings,
    defaultAnalysisColor,
    refreshAnalysisPaint,
    subscribeAnalysisSettings,
    updateAnalysisSettings,
} from "./video-analysis-settings.js";
import type { AnalysisContents } from "./video-analysis-view.js";

const CATEGORY_LABELS: Record<AnalysisCategory, I18nKey> = {
    pedestrians: "videoAnalysis.pedestrians",
    cyclists: "videoAnalysis.cyclists",
    vehicles: "videoAnalysis.vehicles",
    trafficSigns: "videoAnalysis.trafficSigns",
    trafficLights: "videoAnalysis.trafficLights",
    lanes: "videoAnalysis.lanes",
};

const VEHICLE_LABELS: Record<VehicleType, I18nKey> = {
    car: "videoAnalysis.vehicle.car",
    motorcycle: "videoAnalysis.vehicle.motorcycle",
    truck: "videoAnalysis.vehicle.truck",
    tractor: "videoAnalysis.vehicle.tractor",
    van: "videoAnalysis.vehicle.van",
    bus: "videoAnalysis.vehicle.bus",
    other: "videoAnalysis.vehicle.other",
};

const LANE_LABELS: Record<LaneDirection, I18nKey> = {
    same: "videoAnalysis.lane.same",
    opposite: "videoAnalysis.lane.opposite",
};

/** What one overlay adds to the options. */
export interface AnalysisOptions {
    /** Categories of a full analysis. */
    contents?: AnalysisContents;
    /** Vehicle boxes of recordings without a full analysis. */
    hasVehicleBoxes?: boolean;
    hasDistance?: boolean;
    hasPlates?: boolean;
}

const offered = new Set<AnalysisOptions>();
let shared: { refill: () => void; unbind: () => void } | null = null;

/** Offers the options while the analysis is shown. Overlays load separately and share one panel. */
export function offerAnalysisOptions(options: AnalysisOptions): () => void {
    offered.add(options);
    if (shared) shared.refill();
    else shared = bindPanel();
    return () => {
        if (!offered.delete(options)) return;
        if (offered.size > 0) {
            shared?.refill();
            return;
        }
        shared?.unbind();
        shared = null;
    };
}

function mergedOptions(): AnalysisOptions {
    const merged: AnalysisOptions = {};
    for (const { contents, hasVehicleBoxes, hasDistance, hasPlates } of offered) {
        if (contents) merged.contents = contents;
        if (hasVehicleBoxes) merged.hasVehicleBoxes = true;
        if (hasDistance) merged.hasDistance = true;
        if (hasPlates) merged.hasPlates = true;
    }
    return merged;
}

function bindPanel(): { refill: () => void; unbind: () => void } {
    const wrap = document.getElementById("player-video-analysis-options-wrap");
    const button = document.getElementById("player-video-analysis-options");
    const panel = document.getElementById("player-video-analysis-panel");
    if (!wrap || !button || !panel) return { refill: () => {}, unbind: () => {} };

    const isFolded = (): boolean => wrap.dataset.overflowHidden === "true";
    const opener = (): HTMLElement => (isFolded() ? (document.getElementById("player-overflow") ?? button) : button);
    let refresh: Array<() => void> = [];
    let wasFolded = false;

    const popover = createPopover({
        button,
        panel,
        returnFocusTo: opener,
        show: () => {
            wasFolded = isFolded();
            // A folded wrapper is not displayed, so the panel opens by the overflow button.
            if (wasFolded) opener().parentElement?.append(panel);
            refreshAnalysisPaint();
            refresh = fill(panel, mergedOptions());
            panel.hidden = false;
        },
        hide: () => {
            panel.hidden = true;
            refresh = [];
            if (panel.parentElement !== wrap) wrap.append(panel);
        },
        afterOpen: () => panel.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }),
    });
    const onClick = (): void => popover.toggle();
    button.addEventListener("click", onClick);

    const sync = (): void => {
        const isHidden = !isAnalysisShown();
        if (isHidden) popover.close();
        if (wrap.hidden !== isHidden) wrap.hidden = isHidden;
    };
    const folding = new MutationObserver(() => {
        if (popover.isOpen && isFolded() !== wasFolded) popover.close();
    });
    folding.observe(wrap, { attributes: true, attributeFilter: ["data-overflow-hidden"] });
    const cleanups = [
        // The viewer clips whatever reaches past it, so the panel opens upward like the other menus.
        initPlayerPopoverPosition(opener, panel),
        subscribeAnalysis(sync),
        subscribeAnalysisSettings(() => {
            for (const run of refresh) run();
        }),
    ];
    sync();
    return {
        refill: () => {
            if (!popover.isOpen) return;
            refresh = fill(panel, mergedOptions());
            panel.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
        },
        unbind: () => {
            popover.close();
            wrap.hidden = true;
            folding.disconnect();
            button.removeEventListener("click", onClick);
            for (const cleanup of cleanups) cleanup();
            panel.replaceChildren();
        },
    };
}

/** Builds the rows and returns what brings them in line with the settings. */
function fill(panel: HTMLElement, options: AnalysisOptions): Array<() => void> {
    const contents: AnalysisContents = options.contents ?? {
        categories: new Set(options.hasVehicleBoxes ? ["vehicles"] : []),
        vehicleTypes: new Set(),
    };
    const refresh: Array<() => void> = [];

    const colorInput = (key: AnalysisColorKey, label: string): HTMLInputElement => {
        const input = el("input", "analysis-panel__color");
        input.type = "color";
        input.dataset.color = key;
        const name = t("videoAnalysis.color", { name: label });
        input.title = name;
        input.setAttribute("aria-label", name);
        input.addEventListener("input", () =>
            updateAnalysisSettings((draft) => {
                if (input.value === defaultAnalysisColor(key)) delete draft.colors[key];
                else draft.colors[key] = input.value;
            }),
        );
        refresh.push(() => {
            const color = analysisPaint().colors[key];
            if (input.value !== color) input.value = color;
        });
        return input;
    };

    const checkRow = (
        name: string,
        label: string,
        read: (settings: AnalysisSettings) => boolean,
        write: (draft: AnalysisSettings, isOn: boolean) => void,
        color?: AnalysisColorKey,
    ): HTMLElement => {
        const row = el("div", "analysis-panel__row");
        const check = el("button", "view-menu-row");
        check.type = "button";
        check.dataset.option = name;
        check.setAttribute("role", "checkbox");
        const mark = el("span", "view-menu-row__check");
        mark.setAttribute("aria-hidden", "true");
        const icon = lucide(ICONS.check);
        icon.setAttribute("width", "10");
        icon.setAttribute("height", "10");
        icon.setAttribute("stroke-width", "3");
        mark.append(icon);
        check.append(mark, el("span", "view-menu-row__label", label));
        check.addEventListener("click", () => updateAnalysisSettings((draft) => write(draft, !read(draft))));
        refresh.push(() => check.setAttribute("aria-checked", String(read(analysisSettings()))));
        row.append(check);
        if (color) row.append(colorInput(color, label));
        return row;
    };

    const group = (label: string, isOpen: (settings: AnalysisSettings) => boolean, rows: HTMLElement[]) => {
        const node = el("div", "analysis-panel__group");
        node.setAttribute("role", "group");
        node.setAttribute("aria-label", label);
        node.append(...rows);
        refresh.push(() => {
            node.hidden = !isOpen(analysisSettings());
        });
        return node;
    };

    const nodes: HTMLElement[] = [el("div", "view-menu-popover__header", t("videoAnalysis.toggle"))];
    // First, so the former player bar control stays in reach without scrolling on a phone.
    if (options.hasPlates) {
        nodes.push(
            checkRow(
                "showPlates",
                ct("plateOutlines"),
                (settings) => settings.showPlates,
                (draft, next) => {
                    draft.showPlates = next;
                },
            ),
        );
    }
    const addDistance = (): void => {
        if (!options.hasDistance) return;
        nodes.push(
            checkRow(
                "showDistance",
                t("followingDistance.option"),
                (settings) => settings.showDistance,
                (draft, next) => {
                    draft.showDistance = next;
                },
            ),
        );
    };
    for (const category of ANALYSIS_CATEGORIES) {
        // Without a full analysis only what the other overlays bring is listed.
        if (!options.contents && !contents.categories.has(category)) continue;
        const toggle = CATEGORY_TOGGLES[category];
        const label = t(CATEGORY_LABELS[category]);
        const isOn = (settings: AnalysisSettings): boolean => settings[toggle];
        const color = category === "vehicles" || category === "lanes" ? undefined : category;
        const row = checkRow(
            toggle,
            label,
            isOn,
            (draft, next) => {
                draft[toggle] = next;
            },
            color,
        );
        if (!contents.categories.has(category)) markEmpty(row);
        nodes.push(row);
        if (category === "vehicles" && contents.vehicleTypes.size > 0) {
            const types = VEHICLE_TYPES.filter((type) => contents.vehicleTypes.has(type));
            nodes.push(
                group(
                    t("videoAnalysis.vehicleTypes"),
                    isOn,
                    types.map((type) =>
                        checkRow(
                            `vehicle-${type}`,
                            t(VEHICLE_LABELS[type]),
                            (settings) => settings.vehicleTypes[type],
                            (draft, next) => {
                                draft.vehicleTypes[type] = next;
                            },
                            `vehicle-${type}`,
                        ),
                    ),
                ),
            );
        }
        if (category === "vehicles") addDistance();
        if (category === "lanes" && contents.categories.has("lanes")) {
            nodes.push(
                group(
                    label,
                    isOn,
                    LANE_DIRECTIONS.map((direction) => {
                        const text = t(LANE_LABELS[direction]);
                        const lane = el("label", "analysis-panel__row analysis-panel__lane");
                        lane.append(el("span", "view-menu-row__label", text), colorInput(`lane-${direction}`, text));
                        return lane;
                    }),
                ),
            );
        }
        if (category === "lanes" && options.contents) {
            const area = checkRow(
                "showDrivableArea",
                ct("analysisDrivableArea"),
                (settings) => settings.showDrivableArea,
                (draft, next) => {
                    draft.showDrivableArea = next;
                },
                // The area shares the color of the own lane, which only the lanes offer otherwise.
                contents.hasDrivableArea && !contents.categories.has("lanes") ? "lane-same" : undefined,
            );
            if (!contents.hasDrivableArea) markEmpty(area);
            nodes.push(area);
        }
    }

    if (!options.contents && !contents.categories.has("vehicles")) addDistance();
    if (options.contents) {
        const rows = { checkRow, colorInput, markEmpty };
        nodes.push(...maneuverRows(contents.maneuvers ?? new Set(), rows));
        nodes.push(...markingRows(contents.markings ?? new Set(), rows));
    }

    const reset = el("button", "view-menu-row analysis-panel__reset");
    reset.type = "button";
    reset.append(el("span", "view-menu-row__label", t("videoAnalysis.resetColors")));
    reset.addEventListener("click", () => {
        updateAnalysisSettings((draft) => {
            draft.colors = {};
        });
        panel.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    });
    refresh.push(() => {
        reset.hidden = !options.contents || Object.keys(analysisSettings().colors).length === 0;
    });
    nodes.push(reset);
    panel.replaceChildren(...nodes);
    for (const run of refresh) run();
    return refresh;
}

function markEmpty(row: HTMLElement): void {
    row.classList.add("is-empty");
    row.querySelector(".view-menu-row__label")?.after(el("span", "analysis-panel__note", t("videoAnalysis.none")));
}
