#!/usr/bin/env node
// Builds the per-country plate region index the server reader loads offline.
// Usage: node scripts/generate-plate-regions.mjs <checkout of license-plate-regions>
//
// The source holds over 120,000 records, most of them historical, tied to a
// US state the reader cannot tell, or listed one by one for a block of codes.
// Only codes that a layout in server/src/plates/layouts.ts can place on a plate
// still on the road are kept; consecutive codes of one region become a range.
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
const only = (rule, pattern) => ({ ...rule, only: pattern });

/** Mexican series by the format their notes name. The same letters differ by series. */
const MX_SERIES = {
    "AAA-999-A": "car",
    "AA-9999-A": "truck",
    "99-AAA-99": "bus",
    "9AA-999-A": "trailer",
    "AA-9-A": "classic",
    "A99-AAA-9": "border",
    "A-999-AAA": "taxi",
    "9-AAA-99A": "public-truck",
    Y999DA: "demo-y",
    Z999AA: "demo-z",
    "999-NA-999": "metro",
};

/** Countries that hand out blocks of codes. `series` names the block's plate series. */
const RANGES = {
    // Every block since 1990 stays valid; the split block SAV names two states.
    BR: { selects: (record) => /^Range /.test(record.notes ?? ""), series: () => "" },
    MX: {
        selects: (record) => record.is_active && mexicanSeries(record) !== null,
        series: mexicanSeries,
        // The dataset writes ZAA for the pair AA after a leading Z.
        code: (record, series) => (series === "demo-z" ? record.code.slice(1) : record.code),
    },
};

/**
 * `inactive` selects retired codes whose plates are still on the road in the
 * same layout. Other retired codes would attach old regions to current plates.
 */
const SELECTION = {
    AL: [letters("prefix", 2, 2, /remain valid/)],
    AT: [letters("prefix", 1, 2, /phased out/)],
    // Other states reuse the series letters Y and C, so only S and the heavy vehicle letters are safe.
    AU: [
        only(letters("prefix", 1, 1), /^First letter of the general SA series/),
        only(letters("embedded", 1, 1), /^National Heavy Vehicle/),
    ],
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
    GG: [letters("prefix", 2, 2)],
    GI: [letters("prefix", 1, 1)],
    GR: [letters("prefix", 2, 2, /phased out/, /Athos/)],
    HR: [letters("prefix", 2, 2, /remain valid/)],
    ID: [letters("prefix", 1, 2)],
    IE: [letters("embedded", 1, 2)],
    IS: [letters("prefix", 1, 1, /older and classic vehicles/)],
    IT: [letters("blue_band_right", 2, 4, ALL)],
    KH: [{ ...letters("suffix", 3, 20), isInscription: true }],
    MD: [letters("prefix", 1, 2, /1992–2015/, /De facto plate/)],
    ME: [letters("prefix", 2, 2)],
    MK: [letters("prefix", 2, 2)],
    MT: [letters("suffix", 1, 1)],
    MY: [letters("prefix", 1, 2, /phased out|^Exhausted/)],
    NO: [letters("prefix", 2, 2, /^Former passenger car series/)],
    PL: [letters("prefix", 1, 3, /until 2001|1999–2001/)],
    PT: [letters("prefix", 1, 2)],
    RO: [letters("prefix", 1, 2)],
    RS: [letters("prefix", 2, 2, /Still on the official list/)],
    SG: [letters("prefix", 2, 2)],
    SI: [letters("prefix", 2, 2)],
    SK: [letters("prefix", 2, 2, /phased out/)],
    TH: [numbers("embedded", 2, 3)],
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
const covered = {};
let bytes = 0;
for (const country of [...Object.keys(SELECTION), ...Object.keys(RANGES)].sort()) {
    const en = load(join(checkout, "data/countries", `${country}.json`));
    const de = load(join(checkout, "i18n/de/data/countries", `${country}.json`));
    if (en.length !== de.length) throw new Error(`${country}: translations differ in length`);
    const parents = [];
    const parentIndex = new Map();
    const selected = [];
    for (const [index, record] of en.entries()) {
        const local = de[index];
        if (local.code !== record.code || local.position !== record.position) {
            throw new Error(`${country}: translation order differs at record ${index}`);
        }
        const isSelected = RANGES[country]
            ? RANGES[country].selects(record)
            : SELECTION[country].some((rule) => selects(rule, record));
        if (!isSelected) continue;
        const parentKey = `${record.parent_region}\n${local.parent_region}`;
        if (!parentIndex.has(parentKey)) {
            parentIndex.set(parentKey, parents.length);
            parents.push(names(record.parent_region, local.parent_region));
        }
        selected.push({ record, local, parent: parentIndex.get(parentKey) });
    }
    if (selected.length === 0) throw new Error(`${country}: no records selected`);
    const head = `{"countryCode":"${country}","parents":${JSON.stringify(parents)}`;
    let body;
    if (RANGES[country]) {
        const blocks = toRanges(selected, RANGES[country]);
        body = `${head},"regions":[],"names":${JSON.stringify(blocks.names)},"ranges":[\n${blocks.rows.join(",\n")}\n]}\n`;
        counts[country] = blocks.rows.length;
        covered[country] = blocks.covered;
    } else {
        const rows = selected.map(({ record, local, parent }) =>
            JSON.stringify([
                record.code,
                record.position,
                record.code_type,
                record.is_active ? 1 : 0,
                parent,
                ...names(record.region_name, local.region_name),
            ]),
        );
        body = `${head},"regions":[\n${rows.join(",\n")}\n]}\n`;
        counts[country] = rows.length;
    }
    writeFileSync(join(outDir, `${country}.json`), body);
    bytes += Buffer.byteLength(body);
}

const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
const manifest = {
    source: SOURCE,
    commit: COMMIT,
    languages: ["en", "de"],
    fields: ["code", "position", "codeType", "isActive", "parentIndex", "regionName", "regionNameDe"],
    rangeFields: ["first", "last", "position", "isActive", "parentIndex", "nameIndex", "series"],
    total,
    countries: counts,
    /** Single codes the ranges of a country stand for. */
    coveredByRanges: covered,
};
writeFileSync(resolve(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 4)}\n`);
console.log(`wrote ${total} regions of ${Object.keys(counts).length} countries (${bytes} bytes) to ${outDir}`);

function mexicanSeries(record) {
    const format = /format ([A-Z9-]+)/.exec(record.notes ?? "")?.[1];
    return (format && MX_SERIES[format]) ?? null;
}

/** Joins consecutive codes of one region. A code two regions claim is left out. */
function toRanges(selected, rule) {
    const groups = new Map();
    for (const entry of selected) {
        const series = rule.series(entry.record);
        const code = rule.code ? rule.code(entry.record, series) : entry.record.code;
        const key = `${series}\n${entry.record.position}\n${code.length}`;
        if (!groups.has(key)) groups.set(key, { series, position: entry.record.position, codes: new Map() });
        const { codes } = groups.get(key);
        const known = codes.get(code);
        if (known === undefined) codes.set(code, entry);
        else if (known && known.record.region_name !== entry.record.region_name) codes.set(code, null);
    }
    const nameList = [];
    const nameIndex = new Map();
    const rows = [];
    let covered = 0;
    for (const { series, position, codes } of groups.values()) {
        const alphabet = [...new Set([...codes.keys()].join(""))].sort().join("");
        const blocks = [];
        for (const code of [...codes.keys()].sort()) {
            const entry = codes.get(code);
            if (!entry) continue;
            covered += 1;
            const pair = names(entry.record.region_name, entry.local.region_name);
            const nameKey = JSON.stringify(pair);
            if (!nameIndex.has(nameKey)) {
                nameIndex.set(nameKey, nameList.length);
                nameList.push(pair);
            }
            const rest = [position, entry.record.is_active ? 1 : 0, entry.parent, nameIndex.get(nameKey)];
            if (series) rest.push(series);
            const last = blocks[blocks.length - 1];
            if (last && last.key === rest.join() && nextCode(last.last, alphabet) === code) last.last = code;
            else blocks.push({ first: code, last: code, rest, key: rest.join() });
        }
        for (const block of blocks) rows.push(JSON.stringify([block.first, block.last, ...block.rest]));
    }
    return { names: nameList, rows, covered };
}

function nextCode(code, alphabet) {
    const chars = [...code];
    for (let i = chars.length - 1; i >= 0; i -= 1) {
        const at = alphabet.indexOf(chars[i]);
        if (at < alphabet.length - 1) {
            chars[i] = alphabet[at + 1];
            return chars.join("");
        }
        chars[i] = alphabet[0];
    }
    return null;
}

function load(path) {
    return JSON.parse(readFileSync(path, "utf8"));
}

function selects(rule, record) {
    if (record.position !== rule.position || !rule.types.includes(record.code_type)) return false;
    const length = [...record.code].length;
    if (length < rule.min || length > rule.max) return false;
    if (!(rule.isInscription ? /^[A-Z ]+$/ : /^[A-Z0-9]+$/).test(fold(record.code))) return false;
    const notes = record.notes ?? "";
    if (rule.only && !rule.only.test(notes)) return false;
    if (rule.skip?.test(notes)) return false;
    return record.is_active || Boolean(rule.inactive?.test(notes));
}

function fold(code) {
    return code.replace(/Đ/g, "D").normalize("NFD").replace(/\p{M}/gu, "");
}

function names(en, de) {
    return de && de !== en ? [en, de] : [en];
}
