export interface SearchablePlate {
    number: string;
    country: string | null;
    city: string | null;
    regionName?: string | null;
    parentRegion?: string | null;
}

/** Matches a plate by number, country name or code, city or region. A city-only query is enough. */
export function plateMatchesQuery(plate: SearchablePlate, query: string): boolean {
    const needle = fold(query);
    if (!needle) return true;
    const compactNeedle = compact(query);
    if (compactNeedle && compact(plate.number).includes(compactNeedle)) return true;
    if ([plate.regionName, plate.parentRegion, plate.city].some((place) => place && fold(place).includes(needle))) {
        return true;
    }
    return countryNames(plate.country).some((name) => fold(name).includes(needle));
}

function countryNames(country: string | null): string[] {
    if (!country) return [];
    const code = country.toUpperCase();
    const names = [code];
    for (const locale of ["en", "de"] as const) {
        const label = new Intl.DisplayNames([locale], { type: "region" }).of(code);
        if (label) names.push(label);
    }
    return names;
}

function fold(value: string): string {
    return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function compact(value: string): string {
    return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
