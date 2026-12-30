// The options of the video analysis: which categories and vehicle types are
// drawn, and in which colors.

import { t } from "../i18n/index.js";
import type { I18nKey } from "../i18n/keys.js";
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
import { el, ICONS, lucide } from "./elements.js";
import { isAnalysisShown, subscribeAnalysis } from "./video-analysis.js";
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

const EDGE_PX = 8;
const GAP_PX = 4;
/** With less room above the button the panel opens below it. */
const MIN_ROOM_PX = 360;

/** Offers the options while the analysis is shown. */
export function bindAnalysisPanel(contents: AnalysisContents): () => void {
    const wrap = document.getElementById("player-video-analysis-options-wrap");
    const button = document.getElementById("player-video-analysis-options");
    const panel = document.getElementById("player-video-analysis-panel");
    if (!wrap || !button || !panel) return () => {};

    const isFolded = (): boolean => wrap.dataset.overflowHidden === "true";
    const opener = (): HTMLElement => (isFolded() ? (document.getElementById("player-overflow") ?? button) : button);
    let refresh: Array<() => void> = [];
    let wasFolded = false;

    const place = (): void => {
        if (!panel.hidden) placePanel(panel, opener());
    };
    const resized = new ResizeObserver(place);
    const popover = createPopover({
        button,
        panel,
        returnFocusTo: opener,
        show: () => {
            wasFolded = isFolded();
            // A folded wrapper is not displayed, so the panel opens by the overflow button.
            if (wasFolded) opener().parentElement?.append(panel);
            refreshAnalysisPaint();
            refresh = fill(panel, contents);
            panel.hidden = false;
            place();
            resized.observe(panel);
            window.addEventListener("resize", place);
        },
        hide: () => {
            resized.disconnect();
            window.removeEventListener("resize", place);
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
        subscribeAnalysis(sync),
        subscribeAnalysisSettings(() => {
            for (const run of refresh) run();
        }),
    ];
    sync();
    return () => {
        popover.close();
        wrap.hidden = true;
        folding.disconnect();
        button.removeEventListener("click", onClick);
        for (const cleanup of cleanups) cleanup();
        panel.replaceChildren();
    };
}

/** Opens upward like the other player menus, or downward where the bar sits high on a phone. */
function placePanel(panel: HTMLElement, anchor: HTMLElement): void {
    // On a phone the overflow button's wrapper is static and the panel hangs on the bar.
    const at = (panel.offsetParent ?? anchor).getBoundingClientRect();
    const left = EDGE_PX;
    const right = window.innerWidth - EDGE_PX;
    const above = at.top - GAP_PX - EDGE_PX;
    const below = window.innerHeight - at.bottom - GAP_PX - EDGE_PX;
    const isBelow = above < MIN_ROOM_PX && below > above;
    panel.classList.toggle("is-below", isBelow);
    panel.style.maxWidth = `${Math.max(0, right - left)}px`;
    panel.style.maxHeight = `${Math.max(0, isBelow ? below : above)}px`;
    panel.style.translate = "0px";
    const rect = panel.getBoundingClientRect();
    const x = Math.max(left, Math.min(rect.left, right - rect.width));
    panel.style.translate = `${x - rect.left}px`;
}

/** Builds the rows and returns what brings them in line with the settings. */
function fill(panel: HTMLElement, contents: AnalysisContents): Array<() => void> {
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
    for (const category of ANALYSIS_CATEGORIES) {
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
        if (!contents.categories.has(category)) {
            row.classList.add("is-empty");
            row.querySelector(".view-menu-row__label")?.after(
                el("span", "analysis-panel__note", t("videoAnalysis.none")),
            );
        }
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
        reset.hidden = Object.keys(analysisSettings().colors).length === 0;
    });
    nodes.push(reset);
    panel.replaceChildren(...nodes);
    for (const run of refresh) run();
    return refresh;
}
