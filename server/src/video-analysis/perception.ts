import type { Detection, RoadClass } from "./detect.js";
import type { Rect, RgbImage } from "./image.js";
import type { RoadMasks } from "./lanes.js";
import type { LightState, VehicleType } from "./types.js";
import type { VehicleView } from "./vehicle-view.js";

/** Looks again at one object and decides from a few views of it. */
export interface CropJudge<C, R> {
    /** Smallest shorter side, in pixels of the working frame, worth a look. */
    minSize: number;
    cut(image: RgbImage, box: Rect): Uint8Array;
    /** Null when the views do not settle it. */
    judge(crops: readonly Uint8Array[], context: C): Promise<R | null>;
}

/** What the models see in single frames. `pipeline.ts` joins it over time. */
export interface Perception {
    roadUsers(image: RgbImage): Promise<Detection<RoadClass>[]>;
    /** Looks at the whole image or only at `region` of it. Boxes are in pixels of the image. */
    signs(image: RgbImage, region?: Rect): Promise<Detection<"sign" | "light">[]>;
    road(image: RgbImage): Promise<RoadMasks>;
    lightState(image: RgbImage, box: Rect): Promise<LightState>;
    vehicleType?: CropJudge<VehicleType, VehicleType>;
    /** Front, rear and side of the same crops. */
    vehicleView?: CropJudge<null, VehicleView>;
}
