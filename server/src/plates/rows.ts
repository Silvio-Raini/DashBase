import { correctedRegion, isoCountry, ownerRegion, pickRegion, storedCity, storedDetails } from "./details.js";
import { compactPlateText } from "./format.js";
import { assignCorrectionMatches } from "./merge.js";
import {
    type AutomaticPlateReading,
    type ManualPlateReading,
    OWNER_PLATE_CONFIDENCE,
    type PlateCorrection,
    type PlateReadingRow,
    type PlateRegionFields,
} from "./types.js";

export interface RereadPlan {
    /** Kept corrections with their refreshed automatic side. */
    updated: PlateReadingRow[];
    inserted: PlateReadingRow[];
}

export function automaticRow(
    userId: string,
    assetId: string,
    reading: AutomaticPlateReading,
    at: string,
): PlateReadingRow {
    const details = storedDetails(reading);
    return {
        id: crypto.randomUUID(),
        userId,
        assetId,
        number: reading.number,
        country: reading.country,
        city: reading.city,
        confidence: reading.confidence,
        startSec: reading.startSec,
        endSec: reading.endSec,
        boxX: reading.boxX,
        boxY: reading.boxY,
        boxW: reading.boxW,
        boxH: reading.boxH,
        autoNumber: reading.number,
        autoCountry: reading.country,
        autoCity: reading.city,
        autoConfidence: reading.confidence,
        ...details,
        autoRegion: pickRegion(details),
        corrected: false,
        createdAt: at,
        updatedAt: at,
    };
}

export function manualRow(userId: string, assetId: string, reading: ManualPlateReading, at: string): PlateReadingRow {
    const region = reading.regionCode ? pickRegion(reading) : ownerRegion(reading.number, reading.country);
    const row = automaticRow(
        userId,
        assetId,
        { ...reading, ...region, city: reading.city ?? region.regionName, confidence: OWNER_PLATE_CONFIDENCE },
        at,
    );
    return { ...row, corrected: true };
}

export function correctRow(row: PlateReadingRow, patch: PlateCorrection, at: string): PlateReadingRow {
    if (patch.corrected === false) {
        return {
            ...row,
            ...pickRegion(row.autoRegion ?? {}),
            number: row.autoNumber,
            country: row.autoCountry,
            countryCode: isoCountry(row.autoCountry),
            city: row.autoCity,
            confidence: row.autoConfidence,
            corrected: false,
            updatedAt: at,
        };
    }
    const number = patch.number ?? row.number;
    const country = patch.country === undefined ? row.country : patch.country;
    const region = correctedRegion(row, number, country);
    let city = patch.city === undefined ? row.city : storedCity(row, patch.city);
    // A city that only repeated the region follows the corrected plate.
    const previousRegion = row.regionName ?? null;
    if (city === row.city && row.city === previousRegion && region.regionName !== previousRegion) {
        city = region.regionName;
    }
    return {
        ...row,
        ...region,
        number,
        country,
        countryCode: isoCountry(country),
        city,
        confidence: OWNER_PLATE_CONFIDENCE,
        corrected: true,
        updatedAt: at,
    };
}

/** Splits a re-read into refreshed corrections and new automatic rows. */
export function planReread(
    userId: string,
    assetId: string,
    kept: readonly PlateReadingRow[],
    readings: readonly AutomaticPlateReading[],
    at: string,
): RereadPlan {
    const matches = assignCorrectionMatches(kept, readings);
    const updated: PlateReadingRow[] = [];
    const inserted: PlateReadingRow[] = [];
    const matched = new Set<string>();
    readings.forEach((reading, index) => {
        const match = matches[index];
        if (!match) {
            inserted.push(automaticRow(userId, assetId, reading, at));
            return;
        }
        matched.add(match.id);
        const details = storedDetails(reading);
        const autoRegion = pickRegion(details);
        const agrees =
            compactPlateText(match.number) === compactPlateText(reading.number) &&
            isoCountry(match.country) === details.countryCode &&
            (!/\s/.test(match.number.trim()) || match.number.trim().toUpperCase() === reading.number);
        updated.push({
            ...match,
            ...(agrees && autoRegion.regionCode ? autoRegion : keptRegion(match)),
            countryCode: isoCountry(match.country),
            rawPlate: details.rawPlate,
            trackId: details.trackId,
            boxHistory: details.boxHistory,
            autoNumber: reading.number,
            autoCountry: reading.country,
            autoCity: reading.city,
            autoConfidence: reading.confidence,
            autoRegion,
            updatedAt: at,
        });
    });
    for (const row of kept) {
        if (matched.has(row.id)) continue;
        const region = keptRegion(row);
        const autoRegion = row.autoRegion?.regionCode
            ? pickRegion(row.autoRegion)
            : ownerRegion(row.autoNumber, row.autoCountry);
        const isUnchanged =
            !row.trackId &&
            region.regionCode === (row.regionCode ?? null) &&
            autoRegion.regionCode === (row.autoRegion?.regionCode ?? null);
        if (isUnchanged) continue;
        // Track ids count per scan, so an old one could name another vehicle.
        updated.push({ ...row, ...region, trackId: null, autoRegion });
    }
    return { updated, inserted };
}

/** Corrections stored before regions existed get one from their text. */
function keptRegion(row: PlateReadingRow): PlateRegionFields {
    return row.regionCode ? pickRegion(row) : ownerRegion(row.number, row.country);
}
