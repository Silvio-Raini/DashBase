// The user's choice of categories and colors for the video analysis, kept in
// the account settings.

import { getDateLocale, t } from "../i18n/index.js";
import type { I18nKey } from "../i18n/keys.js";
import { readLocalStorageJson, writeLocalStorageJson } from "../local-storage.js";
import { getCssVar, subscribeThemeChange, withAlpha } from "../ui/theme.js";
import { type AnalysisPaint, OBJECT_TAGS, type ObjectTag } from "../video-analysis/draw.js";
import {
    ANALYSIS_COLOR_KEYS,
    type AnalysisColorKey,
    type AnalysisColors,
    type AnalysisSettings,
    readAnalysisSettings,
} from "../video-analysis/settings.js";
import { ct } from "./copy.js";

const STORAGE_KEY = "everydashcam:player:videoAnalysis";

const SIGN_LABELS: Record<string, I18nKey> = {
    stop: "videoAnalysis.sign.stop",
    yield: "videoAnalysis.sign.yield",
    no_entry: "videoAnalysis.sign.noEntry",
};

let settings: AnalysisSettings | null = null;
let paint: AnalysisPaint | null = null;
let isWatchingTheme = false;
const listeners = new Set<() => void>();

export function analysisSettings(): AnalysisSettings {
    settings ??= readAnalysisSettings(readLocalStorageJson(STORAGE_KEY));
    return settings;
}

export function updateAnalysisSettings(change: (draft: AnalysisSettings) => void): void {
    const next = structuredClone(analysisSettings());
    change(next);
    settings = next;
    paint = null;
    writeLocalStorageJson(STORAGE_KEY, next);
    for (const listener of listeners) listener();
}

export function subscribeAnalysisSettings(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** The same object until the settings or the theme change. */
export function analysisPaint(): AnalysisPaint {
    if (paint) return paint;
    if (!isWatchingTheme) {
        isWatchingTheme = true;
        subscribeThemeChange(() => {
            paint = null;
        });
    }
    const current = analysisSettings();
    const colors = {} as AnalysisColors;
    for (const key of ANALYSIS_COLOR_KEYS) colors[key] = current.colors[key] ?? defaultAnalysisColor(key);
    const shade = getCssVar("--analysis-shade");
    paint = {
        settings: current,
        colors,
        halo: withAlpha(shade, "73"),
        labelBackground: withAlpha(shade, "b3"),
        labelText: getCssVar("--analysis-label-text"),
        lightColors: {
            red: getCssVar("--analysis-light-red"),
            yellow: getCssVar("--analysis-light-yellow"),
            green: getCssVar("--analysis-light-green"),
        },
        signLabels: Object.fromEntries(Object.entries(SIGN_LABELS).map(([label, key]) => [label, t(key)])),
        speedLabel: t("videoAnalysis.sign.speed", { speed: "{speed}" }),
        objectTags: Object.fromEntries(OBJECT_TAGS.map((tag) => [tag, t(`videoAnalysis.tag.${tag}`)])) as Record<
            ObjectTag,
            string
        >,
        maneuverLabels: {
            left: ct("analysisSignalLeft"),
            right: ct("analysisSignalRight"),
            hazard: ct("analysisSignalHazard"),
        },
        markingLabels: {
            stopLines: ct("analysisStopLineTag"),
            yieldLines: ct("analysisYieldLineTag"),
            constructionLines: ct("analysisConstructionLineTag"),
        },
        percentLabel: new Intl.NumberFormat(getDateLocale(), { style: "percent" })
            .formatToParts(0.5)
            .map((part) => (part.type === "integer" ? "{percent}" : part.value))
            .join(""),
        fontFamily: getCssVar("--dc-font-ui") || "sans-serif",
    };
    return paint;
}

/** Drops text resolved in an earlier language. */
export function refreshAnalysisPaint(): void {
    paint = null;
}

export function defaultAnalysisColor(key: AnalysisColorKey): string {
    const token = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    // A color input takes only six hex digits.
    return withAlpha(getCssVar(`--analysis-${token}`), "").toLowerCase();
}
