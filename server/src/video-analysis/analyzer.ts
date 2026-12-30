import type { VideoAnalysis } from "./types.js";

export type CameraFacing = "front" | "rear";

export interface AnalyzerInput {
    /** Local path or URL of the recording. */
    path: string;
    /** Size of the original; the file at `path` may be a smaller copy. */
    width: number;
    height: number;
    durationSec: number | null;
    facing: CameraFacing;
}

/** The worker's side of the analysis. The job validates and stores what it returns. */
export interface VideoAnalyzer {
    analyze(input: AnalyzerInput): Promise<Omit<VideoAnalysis, "videoId">>;
}
