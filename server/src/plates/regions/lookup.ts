import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type RegionPosition = "prefix" | "suffix" | "embedded" | "blue_band_right";
export type RegionCodeType = "letters" | "numbers" | "alphanumeric";
export type RegionLanguage = "en" | "de";

/** Language of the names stored with a reading; the API translates on request. */
export const STORED_REGION_LANGUAGE: RegionLanguage = "de";

export interface PlateRegion {
    countryCode: string;
    code: string;
    /** The code in the reader's alphabet, without diacritics. */
    folded: string;
    position: RegionPosition;
    codeType: RegionCodeType;
    isActive: boolean;
    regionName: Record<RegionLanguage, string>;
    parentRegion: Record<RegionLanguage, string>;
}

export interface CountryRegions {
    countryCode: string;
    /** Active regions first, otherwise in dataset order. */
    regions: readonly PlateRegion[];
    byFolded: ReadonlyMap<string, readonly PlateRegion[]>;
    /** Blocks of codes that belong to one region. */
    ranges: readonly RegionRange[];
}

interface RegionRange {
    first: string;
    last: string;
    /** Plate series the block is limited to; empty when it holds for all. */
    series: string;
    region: PlateRegion;
}

type NamePair = [string, string?];
type RegionTuple = [string, RegionPosition, RegionCodeType, 0 | 1, number, string, string?];
type RangeTuple = [string, string, RegionPosition, 0 | 1, number, number, string?];

interface CountryFile {
    countryCode: string;
    parents: NamePair[];
    regions: RegionTuple[];
    names?: NamePair[];
    ranges?: RangeTuple[];
}

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "data");

let countries: ReadonlySet<string> | null = null;
const cache = new Map<string, CountryRegions>();

/** Countries with a vendored index. Reads only the manifest. */
export function regionCountries(): ReadonlySet<string> {
    if (!countries) {
        const manifest = JSON.parse(readFileSync(join(DATA_DIR, "manifest.json"), "utf8")) as {
            countries: Record<string, number>;
        };
        countries = new Set(Object.keys(manifest.countries));
    }
    return countries;
}

/** Fails when the manifest or a country's index is missing from the installation. */
export function assertRegionIndex(): void {
    for (const country of regionCountries()) {
        if (!existsSync(join(DATA_DIR, `${country}.json`))) throw new Error("plate region index missing");
    }
}

/** Loads one country's index on first use and keeps it. Null without an index. */
export function loadCountryRegions(countryCode: string | null): CountryRegions | null {
    if (!countryCode || !regionCountries().has(countryCode)) return null;
    const cached = cache.get(countryCode);
    if (cached) return cached;
    const file = JSON.parse(readFileSync(join(DATA_DIR, `${countryCode}.json`), "utf8")) as CountryFile;
    const regions = file.regions.map(
        ([code, position, codeType, active, parent, name, nameDe]): PlateRegion => ({
            countryCode: file.countryCode,
            code,
            folded: foldRegionCode(code),
            position,
            codeType,
            isActive: active === 1,
            regionName: localized([name, nameDe]),
            parentRegion: localized(file.parents[parent]!),
        }),
    );
    regions.sort((a, b) => Number(b.isActive) - Number(a.isActive));
    const byFolded = new Map<string, PlateRegion[]>();
    for (const region of regions) {
        const list = byFolded.get(region.folded);
        if (list) list.push(region);
        else byFolded.set(region.folded, [region]);
    }
    const ranges = (file.ranges ?? []).map(
        ([first, last, position, active, parent, name, series]): RegionRange => ({
            first,
            last,
            series: series ?? "",
            region: {
                countryCode: file.countryCode,
                code: first,
                folded: first,
                position,
                codeType: "letters",
                isActive: active === 1,
                regionName: localized(file.names![name]!),
                parentRegion: localized(file.parents[parent]!),
            },
        }),
    );
    const loaded = { countryCode: file.countryCode, regions, byFolded, ranges };
    cache.set(countryCode, loaded);
    return loaded;
}

/**
 * Finds the region for a code. An exact spelling wins; a code read without
 * diacritics matches only when one region fits, because the reader cannot
 * tell `BČ` from `BĆ`.
 */
export function findRegion(
    index: CountryRegions,
    code: string,
    position?: RegionPosition,
    series = "",
): PlateRegion | null {
    if (index.ranges.length > 0) {
        const range = rangesOf(index, code, position).find((candidate) => candidate.series === series);
        return range ? inRange(range, code) : null;
    }
    const candidates = (index.byFolded.get(foldRegionCode(code)) ?? []).filter(
        (region) => position === undefined || region.position === position,
    );
    const exact = candidates.find((region) => region.code === code);
    if (exact) return exact;
    const first = candidates[0];
    if (!first) return null;
    return candidates.some((region) => region.code !== first.code) ? null : first;
}

/** Every region a code may stand for, across all series. */
export function regionsForCode(index: CountryRegions, code: string): PlateRegion[] {
    if (index.ranges.length > 0) return rangesOf(index, code).map((range) => inRange(range, code));
    return [...(index.byFolded.get(foldRegionCode(code)) ?? [])];
}

function rangesOf(index: CountryRegions, code: string, position?: RegionPosition): RegionRange[] {
    return index.ranges.filter(
        (range) =>
            code.length === range.first.length &&
            code >= range.first &&
            code <= range.last &&
            (position === undefined || range.region.position === position),
    );
}

function inRange(range: RegionRange, code: string): PlateRegion {
    return { ...range.region, code, folded: code };
}

export function foldRegionCode(code: string): string {
    return code.toUpperCase().replace(/Đ/g, "D").normalize("NFD").replace(/\p{M}/gu, "");
}

export function regionLanguage(value: string | null | undefined): RegionLanguage | null {
    const tag = value?.trim().toLowerCase().slice(0, 2);
    return tag === "de" || tag === "en" ? tag : null;
}

export function _loadedRegionCountriesForTests(): string[] {
    return [...cache.keys()];
}

export function _resetForTests(): void {
    countries = null;
    cache.clear();
}

function localized([en, de]: NamePair): Record<RegionLanguage, string> {
    return { en, de: de ?? en };
}
