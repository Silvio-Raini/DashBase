// Assumed camera geometry and real-world sizes behind the following distance.
// Recordings carry no calibration, so these values hold for every camera.
// Values measured for one camera or car would replace them here, for example
// as a per-account setting passed into `estimateFollowingDistance`. After a
// change, bump DISTANCE_VERSION in job.ts to measure existing recordings again.

/**
 * Focal length at the image center as a share of the frame width, typical of
 * wide-angle dashcams. It equals a 90 degree pinhole view; with the barrel
 * distortion of real lenses the full view is wider. Every estimate scales
 * with this value. Configure a measured focal length here, or per camera.
 * Lens distortion is not corrected: no coefficients are known, and only
 * vehicles near the image center are measured.
 */
export const FOCAL_PER_WIDTH = 0.5;

/**
 * Where the car's own heading lies in the frame, as a share of its width.
 * Configure this when a camera is mounted off center or turned sideways.
 */
export const HEADING_SHARE = 0.5;

/**
 * Typical distance from a windscreen camera to the front bumper, subtracted
 * so the result is the gap between the bumpers. Configure the car's own
 * mounting offset here.
 */
export const CAMERA_TO_BUMPER_M = 1.5;

export const CAR_WIDTH_M = 1.8;
/** Legal maximum width of trucks and buses in Europe. */
export const HEAVY_WIDTH_M = 2.55;
/** Only ranks a motorcycle against other vehicles; its distance is never shown. */
export const MOTORCYCLE_WIDTH_M = 0.8;

/** Standard single-line plate of most European countries. */
export const PLATE_WIDTH_M = 0.52;

/**
 * Countries whose single-line car plates have PLATE_WIDTH_M, with the fewest
 * characters that need the full width. Shorter registrations often sit on
 * shortened plates. Countries with other or varying sizes are left out.
 */
export const PLATE_MIN_CHARACTERS: Readonly<Record<string, number>> = {
    AT: 7,
    BE: 7,
    BG: 7,
    CZ: 7,
    DE: 7,
    DK: 7,
    EE: 6,
    ES: 7,
    FR: 7,
    GB: 7,
    GR: 7,
    HR: 7,
    HU: 6,
    IT: 7,
    LT: 6,
    LU: 6,
    LV: 6,
    NL: 6,
    NO: 7,
    PL: 7,
    PT: 6,
    RO: 7,
    SE: 6,
    SI: 7,
    SK: 7,
    TR: 7,
};
