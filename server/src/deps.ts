import type { Env } from "./env.js";
import type { Store } from "./store/types.js";
import type { ObjectStorage } from "./storage/s3.js";
import type { StoragePathConfig } from "./storage-path.js";
import type { OverlayGpsReader } from "./overlay-gps/read.js";
import type { PlateReader } from "./plates/types.js";
import type { VehicleScanner } from "./following-distance/detect.js";
import type { VideoAnalyzer } from "./video-analysis/analyzer.js";

export interface Deps {
    env: Env;
    store: Store;
    storage: ObjectStorage;
    storagePath: StoragePathConfig;
    now: () => Date;
    /** Tests inject a reader; production uses the local original-frame reader. */
    plates?: PlateReader;
    /** Tests inject a reader; production reads the stored recording. */
    overlayGps?: OverlayGpsReader;
    /** Tests inject a scanner; production runs the local vehicle detector. */
    vehicles?: VehicleScanner;
    /** Tests inject an analyzer; production runs the local models. */
    analyzer?: VideoAnalyzer;
}
