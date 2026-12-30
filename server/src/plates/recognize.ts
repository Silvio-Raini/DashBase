import { readBandText } from "./band-ocr.js";
import { cropBandCode, cropBandCodeWide, findBands, locateRightBand, type PlateBands } from "./bands.js";
import { countryFromBandCode, isSureCountry, MODEL_COUNTRIES, resolveCountry } from "./countries.js";
import {
    ambiguousPrefixLengths,
    hasBandRegion,
    inscriptionPlace,
    isPlausiblePlate,
    parseBandRegion,
    parsePlate,
} from "./format.js";
import type { Rect, RgbImage } from "./image.js";
import { readInscription } from "./inscription.js";
import { COUNTRY_LAYOUTS } from "./layouts.js";
import { type OcrResult, readPlateCrop } from "./ocr.js";
import type { PlateRegion } from "./regions/lookup.js";
import { isMixedCaseSign } from "./road-sign.js";
import { measurePrefixLength } from "./split.js";
import type { PlateTrack, TrackCrop } from "./track.js";
import { majority, plateDistance, type VoteResult, voteCharacters } from "./vote.js";

const MIN_CROP_CONFIDENCE = 0.4;
/** Matches PLATE_SURE_CONFIDENCE in src/cloud/plate-hit.ts; the client marks lower values uncertain. */
export const SURE_TRACK_CONFIDENCE = 0.75;
/** Between this and SURE_TRACK_CONFIDENCE a well-supported track stays as a best guess. */
const MIN_UNCERTAIN_CONFIDENCE = 0.55;
const MIN_UNCERTAIN_LENGTH = 5;
/** A plate read from one crop alone has no second opinion. */
const MIN_SINGLE_CONFIDENCE = 0.9;
const MIN_BAND_CONFIDENCE = 0.5;
const MAX_BAND_CROPS = 3;

export interface CropReading {
    crop: TrackCrop;
    ocr: OcrResult;
    bands: PlateBands;
}

export interface RecognizedTrack {
    track: PlateTrack;
    readings: CropReading[];
    rawPlate: string;
    plate: string;
    compact: string;
    countryCode: string | null;
    region: PlateRegion | null;
    confidence: number;
    best: TrackCrop;
}

export async function readTrack(track: PlateTrack): Promise<CropReading[]> {
    const readings: CropReading[] = [];
    for (const crop of track.crops) {
        const ocr = await readPlateCrop(crop.image);
        if (!ocr || !isPlausiblePlate(ocr.text) || ocr.confidence < MIN_CROP_CONFIDENCE) continue;
        readings.push({ crop, ocr, bands: findBands(crop.image) });
    }
    return readings;
}

/**
 * Votes over the crops of one track. Null when the result is too uncertain.
 * `splits` remembers measured prefix lengths of one scan.
 */
export async function recognizeTrack(
    track: PlateTrack,
    all: readonly CropReading[],
    splits = new Map<string, number>(),
): Promise<RecognizedTrack | null> {
    const readings = consistentReadings(all);
    const vote = voteCharacters(readings.map((reading) => reading.ocr));
    if (!vote) return null;
    vote.confidence = Math.max(vote.confidence, confirmedConfidence(all, vote.text));
    const isUncertain = vote.confidence < SURE_TRACK_CONFIDENCE;
    if (readings.length === 1 && vote.confidence < MIN_SINGLE_CONFIDENCE) return null;
    if (isUncertain && !isSupportedGuess(vote, readings, all.length)) return null;

    const scores = meanScores(readings);
    const hasLeftBand = isMostly(readings, (reading) => reading.bands.left !== null);
    const hasRightBand = isMostly(readings, (reading) => reading.bands.right !== null);
    let bandCountry: string | null = null;
    if (hasLeftBand && !isSureCountry(scores)) {
        const codes = await readBandCodes(readings, (bands) => bands.left);
        bandCountry = majority(codes.map(countryFromBandCode).filter((code) => code !== null));
    }
    const countryCode = resolveCountry({ text: vote.text, scores, hasLeftBand, hasRightBand, bandCountry });
    if (
        await isMixedCaseSign(
            readings.map((reading) => reading.crop.image),
            vote.text,
        )
    ) {
        return null;
    }
    const best = readings.find((reading) => reading.ocr.text === vote.text)?.crop ?? readings[0]!.crop;
    const lengths = ambiguousPrefixLengths(vote.text, countryCode);
    let prefixLength = splits.get(vote.text) ?? null;
    if (prefixLength === null && lengths.length > 0) {
        prefixLength = await measurePrefixLength(best.image, vote.text, lengths);
        if (prefixLength !== null) splits.set(vote.text, prefixLength);
    }
    const parsed = parsePlate(vote.text, countryCode, { prefixLength });
    if (isUncertain && (!countryCode || (COUNTRY_LAYOUTS[countryCode] && !parsed.isKnownLayout))) return null;

    let region = parsed.region;
    if (!region && countryCode && hasBandRegion(countryCode)) region = await readRightBand(readings, countryCode);
    const place = inscriptionPlace(countryCode);
    if (!region && countryCode && place && parsed.isKnownLayout) {
        const found: PlateRegion[] = [];
        for (const reading of readings.slice(0, MAX_BAND_CROPS)) {
            const hit = await readInscription(reading.crop.image, place, countryCode);
            if (hit) found.push(hit);
        }
        region = majority(found);
    }

    return {
        track,
        readings,
        rawPlate: vote.text,
        plate: parsed.plate,
        compact: parsed.compact,
        countryCode,
        region,
        confidence: vote.confidence,
        best,
    };
}

/**
 * Weaker crops that read the very same text confirm a crop that would pass
 * on its own; they must not pull it below the sure level.
 */
function confirmedConfidence(all: readonly CropReading[], text: string): number {
    if (all.some((reading) => reading.ocr.text !== text)) return 0;
    const best = Math.max(...all.map((reading) => voteCharacters([reading.ocr])?.confidence ?? 0));
    return best >= MIN_SINGLE_CONFIDENCE ? best : 0;
}

/**
 * A guess below the sure level needs several crops of one length that back
 * each other and make up most of what the track showed.
 */
function isSupportedGuess(vote: VoteResult, readings: readonly CropReading[], total: number): boolean {
    if (vote.confidence < MIN_UNCERTAIN_CONFIDENCE || vote.voters < 2) return false;
    if (vote.text.length < MIN_UNCERTAIN_LENGTH || !/\d/.test(vote.text)) return false;
    if (readings.length * 3 < total * 2) return false;
    const close = readings.filter((reading) => plateDistance(reading.ocr.text, vote.text) <= 1).length;
    return close >= 2 && close * 2 > readings.length;
}

/** Drops readings of another vehicle that slipped into the track. */
function consistentReadings(readings: readonly CropReading[]): CropReading[] {
    if (readings.length < 2) return [...readings];
    const support = (anchor: CropReading) =>
        readings
            .filter((other) => plateDistance(anchor.ocr.text, other.ocr.text) <= 2)
            .reduce((sum, other) => sum + other.ocr.confidence, 0);
    const anchor = readings.reduce((best, reading) => (support(reading) > support(best) ? reading : best));
    return readings.filter((reading) => plateDistance(anchor.ocr.text, reading.ocr.text) <= 2);
}

/** Reads the code in one blue band of a crop. */
export async function readBandCode(image: RgbImage, band: Rect): Promise<string | null> {
    const crop = cropBandCode(image, band);
    const code = crop ? await readBandText(crop) : null;
    if (!code || code.confidence < MIN_BAND_CONFIDENCE || code.text.length > 4) return null;
    return code.text;
}

async function readRightBand(readings: readonly CropReading[], countryCode: string): Promise<PlateRegion | null> {
    const found: PlateRegion[] = [];
    let tried = 0;
    for (const { crop, bands } of readings) {
        const band = locateRightBand(crop.image, bands);
        if (!band) continue;
        for (const cut of [cropBandCode, cropBandCodeWide]) {
            const image = cut(crop.image, band);
            const code = image ? await readBandText(image) : null;
            const hit =
                code && code.confidence >= MIN_BAND_CONFIDENCE && code.text.length <= 4
                    ? parseBandRegion(code.text, countryCode)
                    : null;
            if (hit) {
                found.push(hit);
                break;
            }
        }
        tried += 1;
        if (tried >= MAX_BAND_CROPS) break;
    }
    return majority(found);
}

async function readBandCodes(
    readings: readonly CropReading[],
    side: (bands: PlateBands) => Rect | null,
): Promise<string[]> {
    const codes: string[] = [];
    const banded = readings.filter((reading) => side(reading.bands) !== null);
    for (const reading of banded.slice(0, MAX_BAND_CROPS)) {
        const code = await readBandCode(reading.crop.image, side(reading.bands)!);
        if (code) codes.push(code);
    }
    return codes;
}

function meanScores(readings: readonly CropReading[]): Float32Array {
    const scores = new Float32Array(MODEL_COUNTRIES.length + 1);
    for (const reading of readings) {
        for (let i = 0; i < scores.length; i += 1) scores[i]! += (reading.ocr.countryScores[i] ?? 0) / readings.length;
    }
    return scores;
}

function isMostly(readings: readonly CropReading[], test: (reading: CropReading) => boolean): boolean {
    return readings.filter(test).length * 2 >= readings.length;
}
