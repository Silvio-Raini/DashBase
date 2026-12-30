// Hands the analysis of the open cloud recordings to the export. The cloud
// editor registers a source; without one the export offers no burn-in.

import { createSubscribers } from "../subscribers.js";
import type { AnalysisPaint } from "./draw.js";
import type { VideoAnalysis } from "./types.js";

export interface AnalysisExportSource {
    /** The analysis of one recording of the trip, with times in that file. */
    analysisOf(file: File): VideoAnalysis | null;
    /** The categories and colors chosen in the player. */
    paint(): AnalysisPaint;
}

let source: AnalysisExportSource | null = null;
const listeners = createSubscribers("analysis-export-source");

/**
 * Registers the source. Call it again, with the same or a new source, when
 * analysis arrives later: an export panel that is already open refreshes then.
 */
export function setAnalysisExportSource(next: AnalysisExportSource | null): void {
    source = next;
    listeners.emit();
}

export function subscribeAnalysisExportSource(listener: () => void): () => void {
    return listeners.subscribe(listener);
}

export function analysisExportSource(): AnalysisExportSource | null {
    return source;
}
