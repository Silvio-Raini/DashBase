import { correctedRegion, isoCountry, ownerRegion, pickRegion, storedCity, storedDetails } from "./details.js";
import { compactPlateText } from "./format.js";
import { assignCorrectionMatches } from "./merge.js";
import { claimsSuppressed, suppressedReadings } from "./suppress.js";
import {
    type AutomaticPlateReading,
    type ManualPlateReading,
    OWNER_PLATE_CONFIDENCE,
    type PlateCorrection,
    type PlateReadingRow,
    type PlateRegionFields,
    type PlateSuppression,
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

function correctRow(row: PlateReadingRow, patch: PlateCorrection, at: string): PlateReadingRow {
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

/** Identifies a vehicle among the sightings of one recording. */
export function vehicleKey(row: { country: string | null; number: string }): string {
    const compact = compactPlateText(row.number) || row.number.trim().toUpperCase();
    return `${(row.country ?? "").trim().toUpperCase()}\n${compact}`;
}

/** `row` followed by every other sighting of its vehicle in the same recording. */
export function vehicleSightings(row: PlateReadingRow, siblings: readonly PlateReadingRow[]): PlateReadingRow[] {
    const key = vehicleKey(row);
    const others = siblings.filter(
        (other) =>
            other.id !== row.id &&
            other.assetId === row.assetId &&
            other.userId === row.userId &&
            vehicleKey(other) === key,
    );
    return [row, ...others];
}

/** Applies a correction to every sighting of the vehicle `row` belongs to. */
export function correctVehicle(
    row: PlateReadingRow,
    siblings: readonly PlateReadingRow[],
    patch: PlateCorrection,
    at: string,
): PlateReadingRow[] {
    const corrected = patch.shared
        ? adoptCorrection(row, patch.shared, at)
        : correctVehicleRow(row, siblings, patch, at);
    const others = vehicleSightings(row, siblings).slice(1);
    return [
        corrected,
        ...others.map((other) => {
            if (patch.corrected === false) return other.corrected ? correctRow(other, patch, at) : other;
            return adoptCorrection(other, corrected, at);
        }),
    ];
}

/**
 * The result one correction has for every sighting of a vehicle. The dialog
 * shows a region and city that only some sightings carry, so those count here.
 */
export function correctVehicleRow(
    row: PlateReadingRow,
    sightings: readonly PlateReadingRow[],
    patch: PlateCorrection,
    at: string,
): PlateReadingRow {
    if (patch.corrected === false) return correctRow(row, patch, at);
    const key = vehicleKey(row);
    const others = sightings.filter((other) => other.id !== row.id && vehicleKey(other) === key);
    const located = row.regionCode ? undefined : others.find((other) => other.regionCode);
    const city = row.city ?? others.find((other) => other.city)?.city ?? null;
    return correctRow({ ...row, ...(located ? pickRegion(located) : {}), city }, patch, at);
}

function adoptCorrection(
    row: PlateReadingRow,
    from: NonNullable<PlateCorrection["shared"]> | PlateReadingRow,
    at: string,
): PlateReadingRow {
    return {
        ...row,
        ...pickRegion(from),
        number: from.number,
        country: from.country,
        countryCode: isoCountry(from.country),
        city: from.city,
        confidence: OWNER_PLATE_CONFIDENCE,
        corrected: true,
        updatedAt: at,
    };
}

/** Splits a re-read into refreshed corrections and new automatic rows, without deleted plates. */
export function planReread(
    userId: string,
    assetId: string,
    kept: readonly PlateReadingRow[],
    found: readonly AutomaticPlateReading[],
    at: string,
    suppressions: readonly PlateSuppression[] = [],
): RereadPlan {
    const suppressed = suppressedReadings(found, suppressions);
    // A suppressed reading may refresh a correction of that plate, never stand alone.
    const readings = found.filter(
        (reading) => !suppressed.has(reading) || kept.some((row) => claimsSuppressed(row, reading)),
    );
    const matches = assignCorrectionMatches(kept, readings);
    const updated: PlateReadingRow[] = [];
    const inserted: PlateReadingRow[] = [];
    const suppressedInserted = new Set<PlateReadingRow>();
    const matched = new Set<string>();
    const correctedTracks = new Map<string, PlateReadingRow>();
    readings.forEach((reading, index) => {
        const match = matches[index];
        if (!match) {
            const row = automaticRow(userId, assetId, reading, at);
            inserted.push(row);
            if (suppressed.has(reading)) suppressedInserted.add(row);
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
            // The player shows the box only along its history, so the span moves with it.
            ...(details.boxHistory.length > 0
                ? {
                      startSec: reading.startSec,
                      endSec: reading.endSec,
                      boxX: reading.boxX,
                      boxY: reading.boxY,
                      boxW: reading.boxW,
                      boxH: reading.boxH,
                  }
                : {}),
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
        if (details.trackId && !correctedTracks.has(details.trackId)) {
            correctedTracks.set(details.trackId, updated[updated.length - 1]!);
        }
    });
    // A sighting the re-read adds to a corrected vehicle takes the correction too.
    const added: PlateReadingRow[] = [];
    for (const row of inserted) {
        const from = row.trackId ? correctedTracks.get(row.trackId) : undefined;
        if (from) added.push(adoptCorrection(row, from, at));
        else if (!suppressedInserted.has(row)) added.push(row);
    }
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
    return { updated, inserted: added };
}

/** Corrections stored before regions existed get one from their text. */
function keptRegion(row: PlateReadingRow): PlateRegionFields {
    return row.regionCode ? pickRegion(row) : ownerRegion(row.number, row.country);
}
