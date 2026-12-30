// The loaded analyses of the open recordings. Other modules read lanes,
// vehicle tracks and road markings here by asset id.

import { createLogger } from "../log.js";
import { readVideoAnalysis } from "../video-analysis/read.js";
import { type AnalysisTimeline, createTimeline } from "../video-analysis/timeline.js";
import { hasAnalysisContent, type VideoAnalysis } from "../video-analysis/types.js";
import { api } from "./api.js";

const log = createLogger("video-analysis");

export interface LoadedAnalysis {
    analysis: VideoAnalysis;
    timeline: AnalysisTimeline;
}

const loaded = new Map<string, LoadedAnalysis>();
let generation = 0;

/** The unfiltered analysis of an open recording, or null without one. */
export function loadedAnalysis(assetId: string): LoadedAnalysis | null {
    return loaded.get(assetId) ?? null;
}

export function hasLoadedAnalysis(assetId: string): boolean {
    return loaded.has(assetId);
}

export function clearLoadedAnalyses(): void {
    generation += 1;
    loaded.clear();
}

/** Replaces the loaded analyses. Resolves to those with something to draw. */
export async function loadAnalyses(assetIds: readonly string[]): Promise<LoadedAnalysis[]> {
    clearLoadedAnalyses();
    const own = generation;
    const results = await Promise.all(assetIds.map(async (id) => [id, await fetchAnalysis(id)] as const));
    if (own !== generation) return [];
    const shown: LoadedAnalysis[] = [];
    for (const [id, analysis] of results) {
        if (!analysis || analysis.frames.length === 0) continue;
        const entry = { analysis, timeline: createTimeline(analysis) };
        loaded.set(id, entry);
        if (hasAnalysisContent(analysis)) shown.push(entry);
    }
    return shown;
}

async function fetchAnalysis(assetId: string): Promise<VideoAnalysis | null> {
    try {
        return readVideoAnalysis(await api<unknown>(`/api/assets/${encodeURIComponent(assetId)}/video-analysis`));
    } catch (err) {
        // Playback stays usable without the analysis.
        log.warn("video analysis unavailable", { err: err instanceof Error ? err.message : "error" });
        return null;
    }
}
