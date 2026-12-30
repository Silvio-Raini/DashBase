/** One stored reading of a plate on an original recording. */
export interface PlateReadingRow {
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
    corrected: boolean;
    createdAt: string;
    updatedAt: string;
}

/** Automatic reading before it is stored. Box values are original-frame pixels. */
export interface AutomaticPlateReading {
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
export const PLATES_VERSION = 1;

export const PLATES_JOB = "plates";
