// Assumed camera geometry and real-world sizes behind the following distance.
// Recordings carry no calibration, so these values hold for every camera of
// the given facing. Values measured for one camera or car would replace them
// here, for example as a per-account setting passed into `estimateFollowingDistance`.
// After a change to the front values, bump DISTANCE_VERSION in job.ts to
// measure existing front recordings again. Rear values have their own version.

export type DistanceFacing = "front" | "rear";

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

/**
 * Typical distance from a rear-window or hatch camera to the rear bumper.
 * Hatch mounts sit closer than a sedan boot; the fixed value is a middle
 * figure for every camera, not one car.
 */
export const REAR_CAMERA_TO_BUMPER_M = 0.5;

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

/**
 * Rear cameras see the front plate. Italy issues a 36 cm front plate, so a
 * 52 cm assumption would size the vehicle too wide. The other countries in
 * the front list keep the same width on both ends.
 */
export const REAR_PLATE_MIN_CHARACTERS: Readonly<Record<string, number>> = Object.fromEntries(
    Object.entries(PLATE_MIN_CHARACTERS).filter(([country]) => country !== "IT"),
);

/** Geometry and size limits for one camera facing. */
export interface DistanceProfile {
    facing: DistanceFacing;
    focalPerWidth: number;
    headingShare: number;
    cameraToBumperM: number;
    /**
     * Share of the frame width, around the heading, in which vehicles are
     * measured. Farther out the lens distorts them and they show their side.
     */
    measuredShare: number;
    /**
     * Largest box width as a share of the measured region. Front cameras clip
     * a close car near half the frame; a rear camera sits nearer the bumper
     * and may see a centered vehicle fill most of the picture.
     */
    maxRegionShare: number;
    /** Height to width of a vehicle seen from straight on. Wider boxes show its side. */
    minCarShape: number;
    plateMinCharacters: Readonly<Record<string, number>>;
    /** Rear outlines keep a vehicle that falls behind and drifts toward the middle. */
    allowReceding: boolean;
}

const FRONT: DistanceProfile = {
    facing: "front",
    focalPerWidth: FOCAL_PER_WIDTH,
    headingShare: HEADING_SHARE,
    cameraToBumperM: CAMERA_TO_BUMPER_M,
    measuredShare: 0.6,
    maxRegionShare: 0.85,
    minCarShape: 0.58,
    plateMinCharacters: PLATE_MIN_CHARACTERS,
    allowReceding: false,
};

const REAR: DistanceProfile = {
    facing: "rear",
    focalPerWidth: FOCAL_PER_WIDTH,
    headingShare: HEADING_SHARE,
    cameraToBumperM: REAR_CAMERA_TO_BUMPER_M,
    // A centered vehicle may be 85 % of the frame wide; the extra 10 % keeps
    // its edges inside the measured part so the width is not clipped.
    measuredShare: 0.95,
    maxRegionShare: 0.9,
    minCarShape: 0.5,
    plateMinCharacters: REAR_PLATE_MIN_CHARACTERS,
    allowReceding: true,
};

export function distanceProfile(facing: DistanceFacing = "front"): DistanceProfile {
    return facing === "rear" ? REAR : FRONT;
}
