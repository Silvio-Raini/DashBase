import { compactPlateText } from "./format.js";
import type { PlateReadingRow } from "./types.js";

export interface PlateGroup {
    key: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    assetCount: number;
    readingCount: number;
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

export function groupPlates(readings: readonly PlateReadingRow[]): PlateGroup[] {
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
            return {
                key,
                number: best.number,
                country: best.country,
                city,
                confidence: best.confidence,
                assetCount: new Set(rows.map((row) => row.assetId)).size,
                readingCount: rows.length,
            };
        })
        .sort((a, b) => a.number.localeCompare(b.number) || (a.country ?? "").localeCompare(b.country ?? ""));
}

export function presentReading(row: PlateReadingRow) {
    return {
        id: row.id,
        assetId: row.assetId,
        number: row.number,
        country: row.country,
        city: row.city,
        confidence: row.confidence,
        startSec: row.startSec,
        endSec: row.endSec,
        box: { x: row.boxX, y: row.boxY, w: row.boxW, h: row.boxH },
        corrected: row.corrected,
        restorable:
            row.corrected &&
            (row.number !== row.autoNumber ||
                row.country !== row.autoCountry ||
                row.city !== row.autoCity ||
                row.confidence !== row.autoConfidence),
    };
}

/** Playback hover needs the reading and the original frame size, not owner ids. */
export function presentPlaybackReading(row: PlateReadingRow) {
    return {
        number: row.number,
        country: row.country,
        city: row.city,
        confidence: row.confidence,
        startSec: row.startSec,
        endSec: row.endSec,
        box: { x: row.boxX, y: row.boxY, w: row.boxW, h: row.boxH },
    };
}

export function presentPlaybackPlates(
    asset: { width: number | null; height: number | null },
    readings: readonly PlateReadingRow[],
) {
    return {
        width: asset.width,
        height: asset.height,
        readings: readings.map(presentPlaybackReading),
    };
}
