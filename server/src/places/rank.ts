import { captureGroups, collapseCaptureGroups } from "../capture-groups.js";
import { isLibraryAsset } from "../library-entry.js";
import { groupPlates, type PlateGroup, plateKey } from "../plates/catalog.js";
import { storedRegion } from "../plates/details.js";
import type { PlateReadingRow } from "../plates/types.js";
import type { AssetRow, GpsPoint } from "../store/types.js";
import { cutOverlay, pointsForVisibleCut, storedCut } from "../visible-cut.js";
import { lookupPlace } from "./lookup.js";

/** How many cities or countries each ranking keeps. */
export const PLACE_RANK_LIMIT = 8;

export interface RankedCity {
    name: string;
    nameDe: string;
    country: string | null;
    count: number;
}

export interface RankedCountry {
    code: string;
    count: number;
}

export interface PlaceRanking {
    cities: RankedCity[];
    countries: RankedCountry[];
}

export interface RoutePlaceInput {
    assets: AssetRow[];
    tracks: ReadonlyMap<string, GpsPoint[]>;
}

export interface PlatePlaceInput {
    /** Assets the readings belong to, with the other cameras of their captures. */
    assets: readonly AssetRow[];
    readings: readonly PlateReadingRow[];
}

/**
 * Rankings of the places a library route visited. Each approved capture group
 * counts once per city or country, using the visible GPS cut.
 */
export function rankRoutePlaces(input: RoutePlaceInput): PlaceRanking {
    const own = input.assets.filter((row) => !row.deletedAt);
    const library = collapseCaptureGroups(own.filter((row) => isLibraryAsset(row, own)));
    const cities = new Map<string, RankedCity>();
    const countries = new Map<string, RankedCountry>();
    for (const asset of library) {
        const points = visiblePoints(asset, input.tracks.get(asset.id) ?? []);
        const seenCities = new Set<string>();
        const seenCountries = new Set<string>();
        for (const cell of uniqueCells(points)) {
            const hit = lookupPlace(cell.lat, cell.lon);
            if (hit.country && !seenCountries.has(hit.country)) {
                seenCountries.add(hit.country);
                bumpCountry(countries, hit.country);
            }
            if (hit.city) {
                const key = cityKey(hit.city, hit.country);
                if (!seenCities.has(key)) {
                    seenCities.add(key);
                    bumpCity(cities, {
                        name: hit.city,
                        nameDe: hit.cityDe ?? hit.city,
                        country: hit.country,
                    });
                }
            }
        }
    }
    return { cities: topCities(cities), countries: topCountries(countries) };
}

/**
 * Rankings of recognized plate origins. Each capture group counts once per
 * city or country, however many of its plates come from there. The dataset
 * region wins over the stored city. The ranking stores places and countries
 * only, never a plate number.
 */
export function rankPlatePlaces(input: PlatePlaceInput): PlaceRanking {
    if (input.readings.length === 0) return emptyPlaceRanking();
    const cities = new Map<string, RankedCity>();
    const countries = new Map<string, RankedCountry>();

    const captureOf = new Map<string, string>();
    const assets = input.assets.filter((row) => !row.deletedAt);
    for (const group of captureGroups(assets)) {
        for (const member of group.members) captureOf.set(member.id, group.key);
    }
    const capturesByPlate = new Map<string, Set<string>>();
    for (const reading of input.readings) {
        const key = plateKey(reading.country, reading.number);
        const captures = capturesByPlate.get(key) ?? new Set<string>();
        captures.add(captureOf.get(reading.assetId) ?? `id:${reading.assetId}`);
        capturesByPlate.set(key, captures);
    }

    const seenCities = new Set<string>();
    const seenCountries = new Set<string>();
    // Grouping across all readings gives one plate the same origin in every capture.
    for (const plate of groupPlates(input.readings)) {
        const country = plate.countryCode ?? plate.country;
        const city = plateCity(plate, country);
        for (const capture of capturesByPlate.get(plate.key) ?? []) {
            if (country && isFirst(seenCountries, `${capture}\n${country}`)) bumpCountry(countries, country);
            if (city && isFirst(seenCities, `${capture}\n${cityKey(city.name, city.country)}`)) bumpCity(cities, city);
        }
    }
    return { cities: topCities(cities), countries: topCountries(countries) };
}

function plateCity(plate: PlateGroup, country: string | null): Omit<RankedCity, "count"> | null {
    const region = storedRegion(plate);
    if (region) return { name: region.regionName.en, nameDe: region.regionName.de, country };
    const city = (plate.regionName ?? plate.city)?.trim();
    return city ? { name: city, nameDe: city, country } : null;
}

function isFirst(seen: Set<string>, key: string): boolean {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
}

export function emptyPlaceRanking(): PlaceRanking {
    return { cities: [], countries: [] };
}

function visiblePoints(asset: AssetRow, points: GpsPoint[]): GpsPoint[] {
    return pointsForVisibleCut(points, storedCut(asset.durationSec, cutOverlay(asset.overlay)));
}

function uniqueCells(points: readonly GpsPoint[]): { lat: number; lon: number }[] {
    const seen = new Set<string>();
    const cells: { lat: number; lon: number }[] = [];
    for (const point of points) {
        if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) continue;
        const lat = Math.round(point.lat * 100) / 100;
        const lon = Math.round(point.lon * 100) / 100;
        const key = `${lat}:${lon}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cells.push({ lat, lon });
    }
    return cells;
}

function cityKey(name: string, country: string | null): string {
    return `${country ?? ""}\n${name}`;
}

function bumpCity(map: Map<string, RankedCity>, city: Omit<RankedCity, "count">): void {
    const key = cityKey(city.name, city.country);
    const current = map.get(key);
    if (current) current.count += 1;
    else map.set(key, { ...city, count: 1 });
}

function bumpCountry(map: Map<string, RankedCountry>, code: string): void {
    const current = map.get(code);
    if (current) current.count += 1;
    else map.set(code, { code, count: 1 });
}

function topCities(map: Map<string, RankedCity>): RankedCity[] {
    return [...map.values()]
        .sort(
            (a, b) =>
                b.count - a.count || a.name.localeCompare(b.name) || (a.country ?? "").localeCompare(b.country ?? ""),
        )
        .slice(0, PLACE_RANK_LIMIT);
}

function topCountries(map: Map<string, RankedCountry>): RankedCountry[] {
    return [...map.values()]
        .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
        .slice(0, PLACE_RANK_LIMIT);
}
