import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { deDict } from "../i18n/de.js";
import { enDict } from "../i18n/en.js";
import { esDict } from "../i18n/es.js";
import { frDict } from "../i18n/fr.js";
import { jaDict } from "../i18n/ja.js";
import { koDict } from "../i18n/ko.js";
import { plDict } from "../i18n/pl.js";
import { ptDict } from "../i18n/pt.js";
import { ruDict } from "../i18n/ru.js";
import { zhDict } from "../i18n/zh.js";

const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
const DICTS = {
    de: deDict,
    en: enDict,
    es: esDict,
    fr: frDict,
    ja: jaDict,
    ko: koDict,
    pl: plDict,
    pt: ptDict,
    ru: ruDict,
    zh: zhDict,
};

describe("hosted product surface", () => {
    it("names DashBase in the document title, noscript and social cards", () => {
        expect(html).toContain(`<title data-i18n="page.title">${enDict["page.title"]!.replace("&", "&amp;")}</title>`);
        expect(html).toContain(`data-i18n="noscript.continue">${enDict["noscript.continue"]}</a>`);
        expect(html).toContain('<meta property="og:site_name" content="DashBase">');
        expect(html).toContain('<meta property="og:title" content="DashBase — GPS map, trim and export">');
        expect(html).toContain('<meta name="twitter:title" content="DashBase — GPS map, trim and export">');
    });

    it("names DashBase in structured data", () => {
        for (const id of ["webapp-jsonld", "website-jsonld", "org-jsonld"]) {
            const match = html.match(
                new RegExp(`<script id="${id}" type="application/ld\\+json">([\\s\\S]*?)</script>`),
            );
            expect(match?.[1], id).toBeDefined();
            expect(JSON.parse(match![1]!).name, id).toBe("DashBase");
        }
    });

    it("keeps every locale page title and noscript link on DashBase", () => {
        for (const [lang, dict] of Object.entries(DICTS)) {
            expect(dict["page.title"], lang).toContain("DashBase");
            expect(dict["page.title"], lang).not.toMatch(/everydashcam/i);
            expect(dict["noscript.continue"], lang).toContain("DashBase");
            expect(dict["noscript.continue"], lang).not.toMatch(/everydashcam/i);
        }
    });

    it("offers no address of the upstream project", () => {
        const publicCopy = {
            "index.html": html,
            "feedback.ts": readFileSync(resolve(process.cwd(), "src/ui/feedback.ts"), "utf8"),
            "404.html": readFileSync(resolve(process.cwd(), "public", "404.html"), "utf8"),
            ...Object.fromEntries(Object.entries(DICTS).map(([lang, dict]) => [lang, JSON.stringify(dict)])),
        };
        for (const [name, copy] of Object.entries(publicCopy)) {
            expect(copy, name).not.toMatch(/mailto:|@everydashcam\.app/);
        }
    });

    it("does not name the upstream project as the product in UI copy", () => {
        for (const [lang, dict] of Object.entries(DICTS)) {
            for (const [key, value] of Object.entries(dict))
                expect(value, `${lang} ${key}`).not.toMatch(/everydashcam/i);
        }
    });

    it("does not claim that recordings stay on the device", () => {
        const claim =
            /(never leave|stays? on|not uploaded|nothing is uploaded).{0,30}(device|computer)|nothing (is|gets) uploaded|verl(ä|a)sst dein Gerät nie|bleiben auf deinem Gerät/i;
        const hosted = html.replace(/<!-- (local|portable)-only:start -->[\s\S]*?<!-- \1-only:end -->/g, "");
        expect(hosted).not.toMatch(claim);
        // The portable edition keeps its own copy about local files; none of it may reach a hosted page.
        for (const dict of [enDict, deDict]) {
            for (const [key, value] of Object.entries(dict)) {
                if (claim.test(value)) expect(hosted, key).not.toContain(key);
            }
        }
    });

    it("names no environment variables or env files in UI copy", () => {
        const operatorTerm = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\.env\b/;
        for (const [lang, dict] of Object.entries(DICTS)) {
            for (const [key, value] of Object.entries(dict)) {
                expect(value, `${lang} ${key}`).not.toMatch(operatorTerm);
            }
        }
        const cloudCopy = readFileSync(resolve(process.cwd(), "src/cloud/copy.ts"), "utf8");
        expect(cloudCopy, "cloud copy").not.toMatch(operatorTerm);
    });

    it("names no NAS vendor in UI copy", () => {
        // Case-sensitive: "unas" is a Spanish word.
        const vendor = /UniFi|UNAS|Synology|QNAP|TrueNAS|Unraid/;
        for (const [lang, dict] of Object.entries(DICTS)) {
            for (const [key, value] of Object.entries(dict)) expect(value, `${lang} ${key}`).not.toMatch(vendor);
        }
        const cloudCopy = readFileSync(resolve(process.cwd(), "src/cloud/copy.ts"), "utf8");
        expect(cloudCopy, "cloud copy").not.toMatch(vendor);
    });
});
