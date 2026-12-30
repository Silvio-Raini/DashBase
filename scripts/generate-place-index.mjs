// Builds the compact offline place index used by the signed-in overview.
// Source: Natural Earth 110m countries and 10m populated places (public domain).
// Runtime ranking never calls a geocoding service.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const outFile = join(repoRoot, "server/src/places/index.json");

const COUNTRIES_URL =
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson";
const PLACES_URL =
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places.geojson";

const countries = await loadGeojson(process.argv[2], COUNTRIES_URL);
const places = await loadGeojson(process.argv[3], PLACES_URL);

const index = {
    countries: countries.features.flatMap(compactCountry),
    cities: places.features.flatMap(compactCity),
};

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(index)}\n`);
console.log(`wrote ${index.countries.length} countries and ${index.cities.length} cities to ${outFile}`);

async function loadGeojson(path, url) {
    if (path) return JSON.parse(readFileSync(path, "utf8"));
    const response = await fetch(url);
    if (!response.ok) throw new Error(`could not download ${url}`);
    return response.json();
}

function compactCountry(feature) {
    const code = iso2(feature.properties?.ISO_A2_EH) ?? iso2(feature.properties?.ISO_A2);
    if (!code) return [];
    const rings = [];
    collectRings(feature.geometry, rings);
    if (rings.length === 0) return [];
    return [{ code, rings: rings.map(simplifyRing).filter((ring) => ring.length >= 4) }];
}

function compactCity(feature) {
    const props = feature.properties ?? {};
    const country = iso2(props.ISO_A2);
    const lat = Number(props.LATITUDE);
    const lon = Number(props.LONGITUDE);
    const name = text(props.NAME_EN) ?? text(props.NAME);
    if (!country || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const nameDe = text(props.NAME_DE) ?? name;
    return [
        {
            lat: roundCoord(lat),
            lon: roundCoord(lon),
            country,
            name,
            nameDe,
        },
    ];
}

function collectRings(geometry, rings) {
    if (!geometry) return;
    if (geometry.type === "Polygon") {
        for (const ring of geometry.coordinates ?? []) rings.push(ring);
        return;
    }
    if (geometry.type === "MultiPolygon") {
        for (const polygon of geometry.coordinates ?? []) {
            for (const ring of polygon) rings.push(ring);
        }
    }
}

function simplifyRing(ring) {
    const out = [];
    for (const point of ring) {
        const lon = roundCoord(point[0]);
        const lat = roundCoord(point[1]);
        const prev = out[out.length - 1];
        if (prev && prev[0] === lon && prev[1] === lat) continue;
        out.push([lon, lat]);
    }
    if (out.length >= 2) {
        const first = out[0];
        const last = out[out.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
    }
    return out;
}

function iso2(value) {
    if (typeof value !== "string") return null;
    const code = value.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : null;
}

function text(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function roundCoord(value) {
    return Math.round(Number(value) * 1000) / 1000;
}
