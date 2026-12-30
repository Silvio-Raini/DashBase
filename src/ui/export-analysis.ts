// The export option that burns the video analysis into the clip.

import { createLogger } from "../log.js";
import type { Channel } from "../parsers/types.js";
import { type AnalysisBurnIn, buildAnalysisBurnIn } from "../transcode/analysis-overlay.js";
import type { OverlayLocaleScript } from "../transcode/overlay-styles.js";
import { type Trip, tripAllCandidates, tripCandidatesByChannel } from "../trips.js";
import type { AnalysisPaint } from "../video-analysis/draw.js";
import { analysisExportSource, subscribeAnalysisExportSource } from "../video-analysis/export-source.js";
import { type AnalysisTimeline, createTimeline } from "../video-analysis/timeline.js";
import { hasAnalysisContent, type VideoAnalysis } from "../video-analysis/types.js";
import { notifyExportStateChanged } from "./export-state.js";

const log = createLogger("export-analysis");

// Keyed by file: entering the export rebuilds the trip but keeps its files,
// and another recording starts with the option off.
let chosenFiles = new Set<File>();
let contentByAnalysis = new WeakMap<VideoAnalysis, boolean>();
let timelineByAnalysis = new WeakMap<VideoAnalysis, AnalysisTimeline>();
let hasReportedFailure = false;

/** A failing source must not break the export panel. */
function guarded<T>(read: () => T, fallback: T): T {
    try {
        return read();
    } catch (err) {
        if (!hasReportedFailure) {
            hasReportedFailure = true;
            log.warn("analysis source failed", { err: err instanceof Error ? err.message : String(err) });
        }
        return fallback;
    }
}

function analysisOf(file: File): VideoAnalysis | null {
    const source = analysisExportSource();
    if (!source) return null;
    return guarded(() => {
        const analysis = source.analysisOf(file);
        if (!analysis) return null;
        let hasContent = contentByAnalysis.get(analysis);
        if (hasContent === undefined) {
            hasContent = hasAnalysisContent(analysis);
            contentByAnalysis.set(analysis, hasContent);
        }
        return hasContent ? analysis : null;
    }, null);
}

/** Whether the export offers the option for this trip. */
export function tripHasAnalysis(trip: Trip | null): boolean {
    if (!trip || !analysisExportSource()) return false;
    return tripAllCandidates(trip).some((candidate) => analysisOf(candidate.file) !== null);
}

export function isAnalysisExportChosen(trip: Trip | null): boolean {
    if (!trip || chosenFiles.size === 0) return false;
    return tripAllCandidates(trip).some((candidate) => chosenFiles.has(candidate.file)) && tripHasAnalysis(trip);
}

export function setAnalysisExportChosen(trip: Trip | null, isChosen: boolean): void {
    chosenFiles = new Set(isChosen && trip ? tripAllCandidates(trip).map((candidate) => candidate.file) : []);
    notifyExportStateChanged();
}

/** Whether the chosen option changes what these cameras export. */
export function isAnalysisInExport(trip: Trip | null, channels: readonly Channel[]): boolean {
    if (!trip || !isAnalysisExportChosen(trip)) return false;
    return channels.some((channel) =>
        tripCandidatesByChannel(trip, channel).some((candidate) => analysisOf(candidate.file) !== null),
    );
}

export function analysisExportPaint(): AnalysisPaint | null {
    const source = analysisExportSource();
    return source ? guarded(() => source.paint(), null) : null;
}

export function analysisTimelineOf(file: File): AnalysisTimeline | null {
    const analysis = analysisOf(file);
    if (!analysis) return null;
    let timeline = timelineByAnalysis.get(analysis);
    if (!timeline) {
        timeline = createTimeline(analysis);
        timelineByAnalysis.set(analysis, timeline);
    }
    return timeline;
}

/** Snapshot for one export run. Needs the trip's own files, before any are substituted. */
export function captureAnalysisBurnIn(
    trip: Trip,
    channels: readonly Channel[],
    startSec: number,
    endSec: number,
    localeScript: OverlayLocaleScript,
): AnalysisBurnIn | null {
    if (!isAnalysisInExport(trip, channels)) return null;
    const paint = analysisExportPaint();
    if (!paint) return null;
    return buildAnalysisBurnIn(trip, channels, startSec, endSec, analysisOf, () => paint, localeScript);
}

/** Refreshes an open export panel when the analysis arrives after it opened. */
export function initExportAnalysis(): void {
    subscribeAnalysisExportSource(notifyExportStateChanged);
}

export function _resetForTests(): void {
    chosenFiles = new Set();
    contentByAnalysis = new WeakMap();
    timelineByAnalysis = new WeakMap();
    hasReportedFailure = false;
}
