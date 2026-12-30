import { medianOf } from "../following-distance/plate-scale.js";
import type { Rect } from "./image.js";
import type { VehicleType } from "./types.js";

/** Height to width of a car seen from straight behind. Wider boxes show its side. */
const MIN_CAR_SHAPE = 0.58;
const MAX_CAR_SHAPE = 0.98;

/**
 * The detector calls many SUVs and pickups trucks. For vehicles too small
 * for the classifier, a truck shaped like a car counts as one. Boxes cut off at the side of
 * the frame do not show the shape.
 */
export function plausibleType(type: VehicleType, boxes: readonly Rect[], frameWidth: number): VehicleType {
    if (type !== "truck") return type;
    const whole = boxes.filter((b) => b.x > frameWidth * 0.01 && b.x + b.w < frameWidth * 0.99);
    if (whole.length === 0) return type;
    const shape = medianOf(whole.map((b) => b.h / b.w));
    return shape >= MIN_CAR_SHAPE && shape <= MAX_CAR_SHAPE ? "car" : type;
}

/** Output order of scripts/export-vehicle-type-model.py. */
export const CLASSIFIER_TYPES = ["car", "van", "truck", "bus", "tractor", "other"] as const;
type ClassifierType = (typeof CLASSIFIER_TYPES)[number];

/** The detector knows no vans or tractors, so only a sure classifier names them. */
const SURE = 0.9;
/** The detector's trucks are often SUVs and pickups; a lower bar corrects them. */
const LIKELY_CAR = 0.6;

/**
 * Corrects the detector's type with the classifier's mean view of the
 * vehicle. The detector's type stands unless the classifier is clear. Null
 * without views to go by.
 */
export function refinedType(detected: VehicleType, views: readonly ArrayLike<number>[]): VehicleType | null {
    if (views.length === 0 || (detected !== "car" && detected !== "truck" && detected !== "bus")) return null;
    const p = (type: ClassifierType) => {
        const i = CLASSIFIER_TYPES.indexOf(type);
        return views.reduce((sum, view) => sum + view[i]!, 0) / views.length;
    };
    if (p("tractor") >= SURE) return "tractor";
    if (p("van") >= SURE) return "van";
    if (detected === "truck" && p("car") >= LIKELY_CAR) return "car";
    if (detected === "bus" && p("car") >= SURE) return "car";
    return detected;
}
