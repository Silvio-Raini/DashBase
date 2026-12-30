import { isoCountry, localizeOrigin, pickRegion } from "./details.js";
import { compactPlateText } from "./format.js";
import { type RegionLanguage, regionLanguage, STORED_REGION_LANGUAGE } from "./regions/lookup.js";
import { vehicleKey } from "./rows.js";
import type { PlateBoxSample, PlateReadingRow, PlateRegionFields } from "./types.js";

export interface PlateGroup extends PlateRegionFields {
    countryCode: string | null;
    key: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    assetCount: number;
    readingCount: number;
}

/** Language for region names: `?lang=` first, then the Accept-Language header. */
export function requestRegionLanguage(request: {
    query(name: string): string | undefined;
    header(name: string): string | undefined;
}): RegionLanguage {
    return (
        regionLanguage(request.query("lang")) ??
        regionLanguage(request.header("accept-language")) ??
        STORED_REGION_LANGUAGE
    );
}

export function plateKey(country: string | null, number: string): string {
    return Buffer.from(`${country ?? ""}\n${compactPlateText(number)}`, "utf8").toString("base64url");
}

export function parsePlateKey(key: string): { country: string | null; compact: string } | null {
    try {
        const decoded = Buffer.from(key, "base64url").toString("utf8");
        const split = decoded.indexOf("\n");
        if (split < 0) return null;
        const country = decoded.slice(0, split);
        const compact = decoded.slice(split + 1);
        if (!compact) return null;
        return { country: country || null, compact };
    } catch {
        return null;
    }
}

/** `captureOf` names the capture an asset belongs to, so its cameras count once. */
export function groupPlates(
    readings: readonly PlateReadingRow[],
    captureOf: (assetId: string) => string = (assetId) => assetId,
): PlateGroup[] {
    const groups = new Map<string, PlateReadingRow[]>();
    for (const reading of readings) {
        const key = plateKey(reading.country, reading.number);
        const list = groups.get(key) ?? [];
        list.push(reading);
        groups.set(key, list);
    }
    return [...groups.entries()]
        .map(([key, rows]) => {
            const best = rows.reduce((current, row) => (row.confidence > current.confidence ? row : current));
            const city = rows.find((row) => row.city)?.city ?? best.city;
            const located = best.regionCode ? best : (rows.find((row) => row.regionCode) ?? best);
            return {
                ...pickRegion(located),
                countryCode: isoCountry(best.country),
                key,
                number: best.number,
                country: best.country,
                city,
                confidence: best.confidence,
                assetCount: new Set(rows.map((row) => captureOf(row.assetId))).size,
                readingCount: rows.length,
            };
        })
        .sort((a, b) => a.number.localeCompare(b.number) || (a.country ?? "").localeCompare(b.country ?? ""));
}

export function presentReading(stored: PlateReadingRow, language: RegionLanguage = STORED_REGION_LANGUAGE) {
    const row = localizeOrigin(stored, language);
    return {
        id: row.id,
        assetId: row.assetId,
        number: row.number,
        country: row.country,
        city: row.city,
        confidence: row.confidence,
        startSec: row.startSec,
        endSec: row.endSec,
        box: boxOf(row),
        countryCode: isoCountry(row.country),
        rawPlate: row.rawPlate ?? null,
        trackId: row.trackId ?? null,
        ...pickRegion(row),
        boxHistory: row.boxHistory ?? [],
        corrected: row.corrected,
        restorable:
            stored.corrected &&
            (stored.number !== stored.autoNumber ||
                stored.country !== stored.autoCountry ||
                stored.city !== stored.autoCity ||
                stored.confidence !== stored.autoConfidence),
    };
}

export interface VehicleSighting {
    readingId: string;
    startSec: number;
    endSec: number;
    box: { x: number; y: number; w: number; h: number };
    corrected: boolean;
}

export interface VehiclePlate extends PlateRegionFields {
    trackId: string | null;
    countryCode: string | null;
    plate: string;
    rawPlate: string | null;
    confidence: number;
    boxHistory: PlateBoxSample[];
    sightings: VehicleSighting[];
}

/** One entry per vehicle of a recording: every sighting of the same plate. */
export function groupVehicles(
    readings: readonly PlateReadingRow[],
    language: RegionLanguage = STORED_REGION_LANGUAGE,
): VehiclePlate[] {
    const groups = new Map<string, PlateReadingRow[]>();
    for (const row of [...readings].sort((a, b) => a.startSec - b.startSec)) {
        const key = vehicleKey(row);
        const list = groups.get(key);
        if (list) list.push(row);
        else groups.set(key, [row]);
    }
    return [...groups.values()].map((rows) => {
        const best = localizeOrigin(
            rows.reduce((current, row) => (row.confidence > current.confidence ? row : current)),
            language,
        );
        return {
            trackId: best.trackId ?? null,
            countryCode: isoCountry(best.country),
            plate: best.number,
            rawPlate: best.rawPlate ?? null,
            ...pickRegion(best),
            confidence: best.confidence,
            boxHistory: rows.flatMap((row) => historyOf(row)),
            sightings: rows.map((row) => ({
                readingId: row.id,
                startSec: row.startSec,
                endSec: row.endSec,
                box: boxOf(row),
                corrected: row.corrected,
            })),
        };
    });
}

function boxOf(row: PlateReadingRow) {
    return { x: row.boxX, y: row.boxY, w: row.boxW, h: row.boxH };
}

function historyOf(row: PlateReadingRow): PlateBoxSample[] {
    return row.boxHistory?.length ? row.boxHistory : [{ t: row.startSec, ...boxOf(row) }];
}

/** Playback hover needs the reading and the original frame size, not owner ids. */
export function presentPlaybackReading(stored: PlateReadingRow, language: RegionLanguage = STORED_REGION_LANGUAGE) {
    const row = localizeOrigin(stored, language);
    return {
        number: row.number,
        country: row.country,
        city: row.city,
        confidence: row.confidence,
        startSec: row.startSec,
        endSec: row.endSec,
        box: boxOf(row),
        ...(row.boxHistory?.length ? { boxHistory: row.boxHistory } : {}),
    };
}

export function presentPlaybackPlates(
    asset: { width: number | null; height: number | null },
    readings: readonly PlateReadingRow[],
    language: RegionLanguage = STORED_REGION_LANGUAGE,
) {
    return {
        width: asset.width,
        height: asset.height,
        readings: readings.map((row) => presentPlaybackReading(row, language)),
    };
}
