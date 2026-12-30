import type { Detection, RoadClass } from "./detect.js";
import type { Rect, RgbImage } from "./image.js";
import type { RoadMasks } from "./lanes.js";
import type { LightState, VehicleType } from "./types.js";

/** Looks again at one object and decides from a few views of it. */
export interface CropJudge<C, R> {
    /** Smallest longer side, in pixels of the working frame, worth a look. */
    minSize: number;
    cut(image: RgbImage, box: Rect): Uint8Array;
    /** Null when the views do not settle it. */
    judge(crops: readonly Uint8Array[], context: C): Promise<R | null>;
}

/** What the models see in single frames. `pipeline.ts` joins it over time. */
export interface Perception {
    roadUsers(image: RgbImage): Promise<Detection<RoadClass>[]>;
    signs(image: RgbImage): Promise<Detection<"sign" | "light">[]>;
    road(image: RgbImage): Promise<RoadMasks>;
    lightState(image: RgbImage, box: Rect): Promise<LightState>;
    vehicleType?: CropJudge<VehicleType, VehicleType>;
    signLabel?: CropJudge<null, string>;
}
