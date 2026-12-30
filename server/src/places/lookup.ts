import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** A GPS sample farther than this from every indexed city stays country-only. */
const CITY_RADIUS_M = 30_000;
const EARTH_M = 6_371_000;

export interface PlaceHit {
    country: string | null;
    city: string | null;
    cityDe: string | null;
}

interface CountryShape {
    code: string;
    rings: [number, number][][];
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
}

interface CityPoint {
    lat: number;
    lon: number;
    country: string;
    name: string;
    nameDe: string;
}

interface PlaceIndex {
    countries: CountryShape[];
    cities: CityPoint[];
    cityBuckets: Map<string, CityPoint[]>;
}

let cached: PlaceIndex | null = null;

/** Offline country and nearest-city lookup. No network geocoder. */
export function lookupPlace(lat: number, lon: number): PlaceHit {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return emptyHit();
    const index = loadIndex();
    const country = countryAt(index, lat, lon);
    const city = nearestCity(index, lat, lon, country);
    return {
        country,
        city: city?.name ?? null,
        cityDe: city?.nameDe ?? null,
    };
}

export function _resetPlaceIndexForTests(): void {
    cached = null;
}

function emptyHit(): PlaceHit {
    return { country: null, city: null, cityDe: null };
}

function loadIndex(): PlaceIndex {
    if (cached) return cached;
    const raw = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "index.json"), "utf8")) as {
        countries: { code: string; rings: [number, number][][] }[];
        cities: CityPoint[];
    };
    const countries = raw.countries.map((country) => ({ ...country, ...ringBounds(country.rings) }));
    const cityBuckets = new Map<string, CityPoint[]>();
    for (const city of raw.cities) {
        const key = bucketKey(city.lat, city.lon);
        const list = cityBuckets.get(key);
        if (list) list.push(city);
        else cityBuckets.set(key, [city]);
    }
    cached = { countries, cities: raw.cities, cityBuckets };
    return cached;
}

function countryAt(index: PlaceIndex, lat: number, lon: number): string | null {
    for (const country of index.countries) {
        const spansAntimeridian = country.maxLon - country.minLon > 180;
        if (!spansAntimeridian && (lon < country.minLon || lon > country.maxLon)) continue;
        if (lat < country.minLat || lat > country.maxLat) continue;
        if (pointInCountry(lon, lat, country.rings)) return country.code;
    }
    return null;
}

function nearestCity(index: PlaceIndex, lat: number, lon: number, country: string | null): CityPoint | null {
    const latSpan = 1;
    const lonSpan = Math.max(1, Math.ceil(1 / Math.max(Math.cos((lat * Math.PI) / 180), 0.2)));
    const originLat = Math.floor(lat);
    const originLon = Math.floor(lon);
    let best: CityPoint | null = null;
    let bestM = CITY_RADIUS_M;
    for (let dLat = -latSpan; dLat <= latSpan; dLat += 1) {
        for (let dLon = -lonSpan; dLon <= lonSpan; dLon += 1) {
            const bucket = index.cityBuckets.get(`${originLat + dLat}:${wrapLon(originLon + dLon)}`);
            if (!bucket) continue;
            for (const city of bucket) {
                if (country && city.country !== country) continue;
                const distance = haversineM(lat, lon, city.lat, city.lon);
                if (distance < bestM) {
                    best = city;
                    bestM = distance;
                }
            }
        }
    }
    return best;
}

function pointInCountry(lon: number, lat: number, rings: [number, number][][]): boolean {
    let inside = false;
    for (const ring of rings) {
        if (pointInRing(lon, lat, ring)) inside = !inside;
    }
    return inside;
}

function pointInRing(lon: number, lat: number, ring: [number, number][]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const xi = ring[i]![0];
        const yi = ring[i]![1];
        const xj = ring[j]![0];
        const yj = ring[j]![1];
        const crosses = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
        if (crosses) inside = !inside;
    }
    return inside;
}

function ringBounds(rings: [number, number][][]): {
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
} {
    let minLon = 180;
    let minLat = 90;
    let maxLon = -180;
    let maxLat = -90;
    for (const ring of rings) {
        for (const [lon, lat] of ring) {
            if (lon < minLon) minLon = lon;
            if (lat < minLat) minLat = lat;
            if (lon > maxLon) maxLon = lon;
            if (lat > maxLat) maxLat = lat;
        }
    }
    return { minLon, minLat, maxLon, maxLat };
}

function bucketKey(lat: number, lon: number): string {
    return `${Math.floor(lat)}:${Math.floor(lon)}`;
}

function wrapLon(lon: number): number {
    if (lon < -180) return lon + 360;
    if (lon >= 180) return lon - 360;
    return lon;
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dLat = p2 - p1;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(a)));
}
