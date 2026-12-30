import { cloudLang, ct } from "./copy.js";
import { el, text } from "./elements.js";
import { plateCountryName, plateFlag } from "./plate-badge.js";

export interface RankedCity {
    name: string;
    nameDe?: string;
    country: string | null;
    count: number;
}

export interface RankedCountry {
    code: string;
    count: number;
}

export interface PlaceRanking {
    cities?: RankedCity[];
    countries?: RankedCountry[];
}

/** Two owner-only rankings: driven route and recognized plates. */
export function dashboardPlaceRankings(
    routePlaces: PlaceRanking | undefined,
    platePlaces: PlaceRanking | undefined,
): HTMLElement {
    const wrap = el("div", "place-rankings");
    wrap.append(
        rankingBlock("route", ct("routePlaces"), ct("emptyRoutePlaces"), routePlaces),
        rankingBlock("plates", ct("platePlaces"), ct("emptyPlatePlaces"), platePlaces),
    );
    return wrap;
}

function rankingBlock(
    kind: "route" | "plates",
    title: string,
    empty: string,
    ranking: PlaceRanking | undefined,
): HTMLElement {
    const section = el("section", "place-ranking");
    section.dataset.ranking = kind;
    section.append(text("h2", title));
    const cities = ranking?.cities ?? [];
    const countries = ranking?.countries ?? [];
    if (cities.length === 0 && countries.length === 0) {
        section.append(text("p", empty));
        return section;
    }
    const columns = el("div", "place-ranking-columns");
    columns.append(cityList(cities), countryList(countries));
    section.append(columns);
    return section;
}

function cityList(cities: RankedCity[]): HTMLElement {
    const block = el("div", "place-ranking-list");
    block.dataset.places = "cities";
    block.append(text("h3", ct("placeCities")));
    if (cities.length === 0) {
        block.append(text("p", "–"));
        return block;
    }
    const list = el("ol", "place-ranking-rows");
    for (const city of cities) {
        const row = el("li", "place-ranking-row");
        row.dataset.place = cityLabel(city);
        const name = el("span", "place-ranking-name");
        const flag = plateFlag(city.country);
        if (flag) {
            const mark = el("span", "place-ranking-flag", flag);
            mark.setAttribute("aria-hidden", "true");
            name.append(mark);
        }
        name.append(document.createTextNode(cityLabel(city)));
        row.append(name, el("span", "place-ranking-count", formatCount(city.count)));
        list.append(row);
    }
    block.append(list);
    return block;
}

function countryList(countries: RankedCountry[]): HTMLElement {
    const block = el("div", "place-ranking-list");
    block.dataset.places = "countries";
    block.append(text("h3", ct("placeCountries")));
    if (countries.length === 0) {
        block.append(text("p", "–"));
        return block;
    }
    const list = el("ol", "place-ranking-rows");
    for (const country of countries) {
        const row = el("li", "place-ranking-row");
        const label = plateCountryName(country.code);
        row.dataset.place = label;
        const name = el("span", "place-ranking-name");
        const flag = plateFlag(country.code);
        if (flag) {
            const mark = el("span", "place-ranking-flag", flag);
            mark.setAttribute("aria-hidden", "true");
            name.append(mark);
        }
        name.append(document.createTextNode(label));
        row.append(name, el("span", "place-ranking-count", formatCount(country.count)));
        list.append(row);
    }
    block.append(list);
    return block;
}

function cityLabel(city: RankedCity): string {
    if (cloudLang() === "de" && city.nameDe?.trim()) return city.nameDe;
    return city.name;
}

function formatCount(count: number): string {
    return new Intl.NumberFormat(cloudLang() === "de" ? "de-DE" : "en-GB").format(count);
}
