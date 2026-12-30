export interface PlateRegionFields {
    regionCode: string | null;
    regionName: string | null;
    parentRegion: string | null;
    isActiveCode: boolean | null;
}

/** One sampled position of a plate in original-frame pixels. */
export interface PlateBoxSample {
    t: number;
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface PlateDetails extends PlateRegionFields {
    /** ISO 3166-1 alpha-2. */
    countryCode: string | null;
    /** The voted text before correction and formatting. */
    rawPlate: string | null;
    /** Shared by every sighting of one vehicle in a recording. */
    trackId: string | null;
    boxHistory: PlateBoxSample[];
}

/**
 * One stored sighting of a plate on an original recording. Stores fill every
 * detail field; they stay optional for rows built without them.
 */
export interface PlateReadingRow extends Partial<PlateDetails> {
    id: string;
    userId: string;
    assetId: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number;
    endSec: number;
    boxX: number;
    boxY: number;
    boxW: number;
    boxH: number;
    autoNumber: string;
    autoCountry: string | null;
    autoCity: string | null;
    autoConfidence: number;
    autoRegion?: PlateRegionFields;
    corrected: boolean;
    createdAt: string;
    updatedAt: string;
}

/** Automatic reading before it is stored. Box values are original-frame pixels. */
export interface AutomaticPlateReading extends Partial<PlateDetails> {
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number;
    endSec: number;
    boxX: number;
    boxY: number;
    boxW: number;
    boxH: number;
}

/** A reading the owner adds by hand. The store sets its confidence. */
export type ManualPlateReading = Omit<AutomaticPlateReading, "confidence">;

/** The store sets the confidence of a corrected reading. */
export interface PlateCorrection {
    number?: string;
    country?: string | null;
    city?: string | null;
    /** False restores the last automatic reading. */
    corrected?: boolean;
    /** Finished result for a vehicle seen in several recordings. Only the server sets it. */
    shared?: Pick<PlateReadingRow, "number" | "country" | "city"> & PlateRegionFields;
}

/**
 * What remains of a sighting the owner deleted. Time span and path identify
 * the object across re-reads; the texts only add to that.
 */
export interface PlateSuppression {
    id: string;
    userId: string;
    assetId: string;
    /** Compact texts the sighting carried: automatic, raw and corrected. */
    texts: string[];
    startSec: number;
    endSec: number;
    boxX: number;
    boxY: number;
    boxW: number;
    boxH: number;
    boxHistory: PlateBoxSample[];
    /** False for a plate added by hand, whose box is only a placeholder. */
    hasLocation: boolean;
    createdAt: string;
}

export interface PlateReader {
    readOriginal(input: {
        path: string;
        durationSec: number | null;
        width: number | null;
        height: number | null;
    }): Promise<AutomaticPlateReading[]>;
}

/** Confidence stored for every reading the owner corrects or adds by hand. */
export const OWNER_PLATE_CONFIDENCE = 1;

/** Bump when a re-read should replace older automatic readings. */
export const PLATES_VERSION = 3;

export const PLATES_JOB = "plates";
