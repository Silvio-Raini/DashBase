// Hands the analysis of the open cloud recordings to the export. The cloud
// editor registers a source; without one the export offers no burn-in.

import type { AnalysisPaint } from "./draw.js";
import type { VideoAnalysis } from "./types.js";

export interface AnalysisExportSource {
    /** The analysis of one recording of the trip, with times in that file. */
    analysisOf(file: File): VideoAnalysis | null;
    /** The categories and colors chosen in the player. */
    paint(): AnalysisPaint;
}

let source: AnalysisExportSource | null = null;

export function setAnalysisExportSource(next: AnalysisExportSource | null): void {
    source = next;
}

export function analysisExportSource(): AnalysisExportSource | null {
    return source;
}
