import type { VideoAnalysis } from "./types.js";

export type CameraFacing = "front" | "rear";

export interface AnalyzerInput {
    /** Local path or URL of the original recording. */
    path: string;
    /** A lighter copy to read when the original cannot be decoded. */
    fallbackPath?: string;
    /** Size of the original; a fallback copy may be smaller. */
    width: number;
    height: number;
    durationSec: number | null;
    facing: CameraFacing;
}

/** The worker's side of the analysis. The job validates and stores what it returns. */
export interface VideoAnalyzer {
    analyze(input: AnalyzerInput): Promise<Omit<VideoAnalysis, "videoId">>;
}
