#!/usr/bin/env node
// Builds the per-country plate region index the server reader loads offline.
// Usage: node scripts/generate-plate-regions.mjs <checkout of license-plate-regions>
//
// The source holds over 120,000 records, most of them historical or tied to a
// US state or Mexican vehicle class the reader cannot tell. Only codes that a
// layout in server/src/plates/layouts.ts can place on a current plate are kept.
// Change both together and bump PLATES_VERSION when readings should change.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = "https://github.com/Silvio-Raini/license-plate-regions";
const COMMIT = "7e2f63cf0ffed9c255b03e1a9deb63f3b2d91053";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "server/src/plates/regions/data");

const letters = (position, min, max, inactive = null, skip = null) => ({
    position,
    types: ["letters"],
    min,
    max,
    inactive,
    skip,
});
const numbers = (position, min, max, inactive = null) => ({ position, types: ["numbers"], min, max, inactive });
const ALL = /.*/;

/**
 * `inactive` selects retired codes whose plates are still on the road in the
 * same layout. Other retired codes would attach old regions to current plates.
 */
const SELECTION = {
    AL: [letters("prefix", 2, 2, /remain valid/)],
    AT: [letters("prefix", 1, 2, /phased out/)],
    AZ: [numbers("prefix", 2, 2)],
    BG: [letters("prefix", 1, 2, /remain valid/)],
    BY: [numbers("suffix", 1, 1)],
    CH: [letters("prefix", 2, 2)],
    CZ: [
        letters("embedded", 1, 1),
        letters("prefix", 1, 2, /1960–2001/, /separate code for mopeds|never (?:issued|used)/),
    ],
    DE: [letters("prefix", 1, 3, /^Being phased out/)],
    ES: [letters("prefix", 1, 2, /until September 2000|until 199[28]|1926–1997/)],
    FR: [{ position: "blue_band_right", types: ["numbers", "alphanumeric"], min: 2, max: 3, inactive: null }],
    GB: [letters("prefix", 2, 2, ALL), letters("embedded", 2, 2, /Northern Ireland/)],
    GR: [letters("prefix", 2, 2, /phased out/, /Athos/)],
    HR: [letters("prefix", 2, 2, /remain valid/)],
    ID: [letters("prefix", 1, 2)],
    IE: [letters("embedded", 1, 2)],
    IT: [letters("blue_band_right", 2, 4, ALL)],
    MD: [letters("prefix", 1, 2, /1992–2015/, /De facto plate/)],
    ME: [letters("prefix", 2, 2)],
    MK: [letters("prefix", 2, 2)],
    MY: [letters("prefix", 1, 2, /phased out|^Exhausted/)],
    NO: [letters("prefix", 2, 2, /^Former passenger car series/)],
    PL: [letters("prefix", 1, 3, /until 2001|1999–2001/)],
    RO: [letters("prefix", 1, 2)],
    RS: [letters("prefix", 2, 2, /Still on the official list/)],
    SI: [letters("prefix", 2, 2)],
    SK: [letters("prefix", 2, 2, /phased out/)],
    TR: [numbers("prefix", 2, 2)],
    UA: [letters("prefix", 2, 2, /occupied by Russia|2021-2023/, /Never issued/)],
    VN: [numbers("prefix", 2, 2, ALL)],
};

const checkout = process.argv[2];
if (!checkout) {
    console.error(`usage: node scripts/generate-plate-regions.mjs <checkout of ${SOURCE} at ${COMMIT}>`);
    process.exit(1);
}
const head = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== COMMIT) throw new Error(`checkout is at ${head}, expected ${COMMIT}`);

mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(outDir)) if (name.endsWith(".json")) rmSync(join(outDir, name));

const counts = {};
let bytes = 0;
for (const [country, rules] of Object.entries(SELECTION)) {
    const en = load(join(checkout, "data/countries", `${country}.json`));
    const de = load(join(checkout, "i18n/de/data/countries", `${country}.json`));
    if (en.length !== de.length) throw new Error(`${country}: translations differ in length`);
    const parents = [];
    const parentIndex = new Map();
    const regions = [];
    for (const [index, record] of en.entries()) {
        const local = de[index];
        if (local.code !== record.code || local.position !== record.position) {
            throw new Error(`${country}: translation order differs at record ${index}`);
        }
        if (!rules.some((rule) => selects(rule, record))) continue;
        const parentKey = `${record.parent_region}\n${local.parent_region}`;
        if (!parentIndex.has(parentKey)) {
            parentIndex.set(parentKey, parents.length);
            parents.push(names(record.parent_region, local.parent_region));
        }
        const row = [
            record.code,
            record.position,
            record.code_type,
            record.is_active ? 1 : 0,
            parentIndex.get(parentKey),
            ...names(record.region_name, local.region_name),
        ];
        regions.push(JSON.stringify(row));
    }
    if (regions.length === 0) throw new Error(`${country}: no records selected`);
    const body = `{"countryCode":"${country}","parents":${JSON.stringify(parents)},"regions":[\n${regions.join(",\n")}\n]}\n`;
    writeFileSync(join(outDir, `${country}.json`), body);
    counts[country] = regions.length;
    bytes += Buffer.byteLength(body);
}

const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
const manifest = {
    source: SOURCE,
    commit: COMMIT,
    languages: ["en", "de"],
    fields: ["code", "position", "codeType", "isActive", "parentIndex", "regionName", "regionNameDe"],
    total,
    countries: counts,
};
writeFileSync(resolve(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 4)}\n`);
console.log(`wrote ${total} regions of ${Object.keys(counts).length} countries (${bytes} bytes) to ${outDir}`);

function load(path) {
    return JSON.parse(readFileSync(path, "utf8"));
}

function selects(rule, record) {
    if (record.position !== rule.position || !rule.types.includes(record.code_type)) return false;
    const length = [...record.code].length;
    if (length < rule.min || length > rule.max) return false;
    if (!/^[A-Z0-9]+$/.test(fold(record.code))) return false;
    const notes = record.notes ?? "";
    if (rule.skip?.test(notes)) return false;
    return record.is_active || Boolean(rule.inactive?.test(notes));
}

function fold(code) {
    return code.replace(/Đ/g, "D").normalize("NFD").replace(/\p{M}/gu, "");
}

function names(en, de) {
    return de && de !== en ? [en, de] : [en];
}
