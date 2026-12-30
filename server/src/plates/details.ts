import { isIsoCountry } from "./countries.js";
import { isOutsidePlateText, parsePlate } from "./format.js";
import {
    loadCountryRegions,
    type PlateRegion,
    type RegionLanguage,
    regionsForCode,
    STORED_REGION_LANGUAGE,
} from "./regions/lookup.js";
import type { AutomaticPlateReading, PlateDetails, PlateReadingRow, PlateRegionFields } from "./types.js";

export const NO_REGION: PlateRegionFields = {
    regionCode: null,
    regionName: null,
    parentRegion: null,
    isActiveCode: null,
};

export function regionFields(region: PlateRegion | null): PlateRegionFields {
    if (!region) return { ...NO_REGION };
    return {
        regionCode: region.code,
        regionName: region.regionName[STORED_REGION_LANGUAGE],
        parentRegion: region.parentRegion[STORED_REGION_LANGUAGE] || null,
        isActiveCode: region.isActive,
    };
}

export function pickRegion(fields: Partial<PlateRegionFields>): PlateRegionFields {
    return {
        regionCode: fields.regionCode ?? null,
        regionName: fields.regionName ?? null,
        parentRegion: fields.parentRegion ?? null,
        isActiveCode: fields.isActiveCode ?? null,
    };
}

export function isoCountry(country: string | null): string | null {
    const code = country?.trim().toUpperCase() ?? null;
    return isIsoCountry(code) ? code : null;
}

/** Every detail field of a reading about to be stored. */
export function storedDetails(reading: Omit<AutomaticPlateReading, "confidence">): PlateDetails {
    return {
        ...pickRegion(reading),
        countryCode: isoCountry(reading.countryCode ?? reading.country),
        rawPlate: reading.rawPlate ?? null,
        trackId: reading.trackId ?? null,
        boxHistory: reading.boxHistory ?? [],
    };
}

/** Region of a plate the owner typed. The typed characters stay as they are. */
export function ownerRegion(number: string, country: string | null): PlateRegionFields {
    return regionFields(parsePlate(number, isoCountry(country), { canCorrect: false }).region);
}

/**
 * Region after an owner correction. A code read from a band or an inscription
 * is not part of the number, so it survives while the country stays.
 */
export function correctedRegion(row: PlateReadingRow, number: string, country: string | null): PlateRegionFields {
    const isSameCountry = isoCountry(country) === isoCountry(row.country);
    if (isSameCountry && number === row.number) return pickRegion(row);
    const next = ownerRegion(number, country);
    if (next.regionCode || !isSameCountry || !row.regionCode) return next;
    return isOutsidePlateText(row.regionCode, isoCountry(country)) ? pickRegion(row) : next;
}

/** The dataset entry behind stored region fields, for other languages. */
export function storedRegion(fields: {
    country: string | null;
    regionCode?: string | null;
    regionName?: string | null;
}): PlateRegion | null {
    if (!fields.regionCode) return null;
    const index = loadCountryRegions(isoCountry(fields.country));
    if (!index) return null;
    const candidates = regionsForCode(index, fields.regionCode).filter((region) => region.code === fields.regionCode);
    const named = candidates.find(
        (region) => region.regionName.de === fields.regionName || region.regionName.en === fields.regionName,
    );
    return named ?? candidates[0] ?? null;
}

/** Region names in the requested language. A city taken from the region follows. */
export function localizeOrigin<T extends { country: string | null; city: string | null } & Partial<PlateRegionFields>>(
    fields: T,
    language: RegionLanguage,
): T {
    if (language === STORED_REGION_LANGUAGE || !fields.regionCode) return fields;
    const region = storedRegion(fields);
    if (!region || region.regionName[STORED_REGION_LANGUAGE] !== fields.regionName) return fields;
    return {
        ...fields,
        city: fields.city === fields.regionName ? region.regionName[language] : fields.city,
        regionName: region.regionName[language],
        parentRegion: region.parentRegion[language] || null,
    };
}

/** Maps a translated city the client sends back unchanged onto the stored name. */
export function storedCity(row: PlateReadingRow, city: string | null): string | null {
    if (!city || !row.regionName || row.city !== row.regionName || city === row.city) return city;
    const region = storedRegion(row);
    return region && Object.values(region.regionName).includes(city) ? row.city : city;
}
