// What the video analysis found in one recording. The server stores and
// validates the same shape (server/src/video-analysis/types.ts).

export const VEHICLE_TYPES = ["car", "motorcycle", "truck", "tractor", "van", "bus", "other"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const LIGHT_STATES = ["red", "yellow", "green", "unknown"] as const;
export type LightState = (typeof LIGHT_STATES)[number];

export const LANE_DIRECTIONS = ["same", "opposite"] as const;
export type LaneDirection = (typeof LANE_DIRECTIONS)[number];

export const LANE_STYLES = ["solid", "dashed"] as const;
export type LaneStyle = (typeof LANE_STYLES)[number];

export const LANE_SHAPES = ["polyline", "polygon"] as const;
export type LaneShape = (typeof LANE_SHAPES)[number];

/** Pixels of the analysis frame (`width` by `height`). */
export type AnalysisBox = readonly [x: number, y: number, w: number, h: number];
export type AnalysisPoint = readonly [x: number, y: number];

export interface DetectedObject {
    /** Stays the same for one object across frames. */
    id: string;
    box: AnalysisBox;
    confidence: number;
}

export interface DetectedVehicle extends DetectedObject {
    type: VehicleType;
}

export interface DetectedSign extends DetectedObject {
    /** Type of the sign, such as `speed_50`. Absent when unknown. */
    label?: string;
}

export interface DetectedLight extends DetectedObject {
    state: LightState;
}

export interface DetectedLane {
    /** Stays the same for one lane across frames. */
    id: string;
    direction: LaneDirection;
    points: readonly AnalysisPoint[];
    /** Marking of the line. Absent when unknown. */
    style?: LaneStyle;
    /** A polyline when absent. */
    shape?: LaneShape;
    confidence?: number;
}

export interface AnalysisFrame {
    /** Seconds in the original file. */
    t: number;
    pedestrians: readonly DetectedObject[];
    cyclists: readonly DetectedObject[];
    vehicles: readonly DetectedVehicle[];
    trafficSigns: readonly DetectedSign[];
    trafficLights: readonly DetectedLight[];
    lanes: readonly DetectedLane[];
}

export interface VideoAnalysis {
    videoId: string;
    /** Frame rate of the recording. `frames` may be sampled less often. */
    fps: number;
    width: number;
    height: number;
    /** In ascending time. */
    frames: readonly AnalysisFrame[];
}

export const ANALYSIS_CATEGORIES = [
    "pedestrians",
    "cyclists",
    "vehicles",
    "trafficSigns",
    "trafficLights",
    "lanes",
] as const;
export type AnalysisCategory = (typeof ANALYSIS_CATEGORIES)[number];

export function hasAnalysisContent(analysis: VideoAnalysis): boolean {
    return analysis.frames.some((frame) => ANALYSIS_CATEGORIES.some((category) => frame[category].length > 0));
}
