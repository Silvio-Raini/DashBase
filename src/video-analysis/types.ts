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

/** Geometry shared by everything painted on the road. */
export interface RoadGeometry {
    /** Stays the same for one marking across frames. */
    id: string;
    points: readonly AnalysisPoint[];
    /** A polyline when absent. */
    shape?: LaneShape;
    /** Pattern of the line. Absent when unknown. */
    style?: LaneStyle;
    confidence?: number;
}

export interface DetectedLane extends RoadGeometry {
    direction: LaneDirection;
}

/**
 * A road marking other than a lane. `kind` is open, so further kinds need no
 * change to storage or validation. The overlay does not draw them.
 */
export interface RoadMarking extends RoadGeometry {
    /** Lower-case identifier such as `stop_line`. */
    kind: string;
    /** Facts specific to the kind. */
    attributes?: Record<string, string | number | boolean>;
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
    /** Outline of the road surface ahead, shown together with the lanes. */
    drivableArea?: readonly AnalysisPoint[];
    roadMarkings?: readonly RoadMarking[];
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
    return analysis.frames.some(
        (frame) =>
            frame.drivableArea !== undefined || ANALYSIS_CATEGORIES.some((category) => frame[category].length > 0),
    );
}
