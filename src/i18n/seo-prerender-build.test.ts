// Tests for the SEO build pipeline. Run rendering in-memory (no file IO)
// by directly invoking the helpers exported from seo-prerender.ts on a
// representative source HTML fragment.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dynamicBaselinePlugin } from "../../vite-plugins/dynamic-baseline.js";
import { stringifyJsonLd } from "../../vite-plugins/html-utils.js";
import { renderSeoAlternates } from "../../vite-plugins/seo-alternates.js";
import { addNoIndexHeader, applyLocale, getPrerenderLocales, getSeoLocales } from "../../vite-plugins/seo-prerender.js";
import { getAllBrandsCommaSeparated } from "../../vite-plugins/supported-brands.js";
import { SEO_LOCALES, getHreflangCodes, getIndexableSeoLocales } from "./seo-config.js";

afterEach(() => {
    vi.unstubAllEnvs();
});

describe("addNoIndexHeader", () => {
    it("keeps security headers and noindex together in the single global Pages rule", () => {
        const source = readFileSync(new URL("../../public/_headers", import.meta.url), "utf8");
        const output = addNoIndexHeader(source);
        expect([...output.matchAll(/^\/\*$/gm)]).toHaveLength(1);
        const global = output.split(/^\/\*$/m)[1]!.split(/^\/\S/m)[0]!;
        expect(global).toContain("  X-Robots-Tag: noindex\n");
        for (const header of ["Content-Security-Policy", "Strict-Transport-Security", "X-Frame-Options", "Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy"]) {
            const original = source.split("\n").find((line) => line.startsWith(`  ${header}:`));
            expect(original, `${header} exists in the source policy`).toBeDefined();
            expect(global).toContain(original!);
        }
        expect(output.split(/^\/\*$/m)[0]).toBe(source.split(/^\/\*$/m)[0]);
    });

    it("rejects missing or duplicate global rules instead of shadowing the policy", () => {
        expect(() => addNoIndexHeader("/assets/*\n  Cache-Control: immutable\n")).toThrow("exactly one global headers rule");
        expect(() => addNoIndexHeader("/*\n  X-Frame-Options: DENY\n/*\n  X-Robots-Tag: noindex\n")).toThrow("exactly one global headers rule");
    });
});

describe("getPrerenderLocales", () => {
    it("returns one entry per indexable locale", () => {
        const locales = getPrerenderLocales();
        expect(locales.length).toBe(getIndexableSeoLocales().length);
    });

    it("backwards-compat alias getSeoLocales matches", () => {
        expect(getSeoLocales().length).toBe(getPrerenderLocales().length);
    });

    it("every entry has an og title and description (either from override or derived)", () => {
        for (const loc of getPrerenderLocales()) {
            expect(loc.ogTitle.length).toBeGreaterThan(0);
            expect(loc.ogDescription.length).toBeGreaterThan(0);
            expect(loc.twitterDescription.length).toBeGreaterThan(0);
        }
    });

    it("derived og title strips the site-name tail when present", () => {
        // For locales without hand-written overrides, og title should be
        // page.title minus the " | DashBase" SERP tail. Check at least one
        // locale where derivation kicks in (de has no OG_OVERRIDES entry).
        const de = getPrerenderLocales().find((l) => l.seo.lang === "de");
        expect(de).toBeDefined();
        expect(de?.ogTitle.includes(" | DashBase"), "OG title must not carry the SERP site-name tail").toBe(false);
    });
});

describe("hreflang graph completeness", () => {
    it("hreflang values across SEO_LOCALES are unique, generic aliases included", () => {
        // Aliases live in the same namespace as primary codes - a duplicate
        // (e.g. two locales both claiming "pt") would make the cluster
        // ambiguous for crawlers.
        const hreflangs = SEO_LOCALES.flatMap((l) => getHreflangCodes(l));
        expect(new Set(hreflangs).size).toBe(hreflangs.length);
    });

    it("every locale has a non-empty urlSegment - root is a redirect stub, not a locale", () => {
        for (const loc of SEO_LOCALES) {
            expect(loc.urlSegment, `${loc.lang} must have non-empty urlSegment`).not.toBe("");
        }
    });
});

// Minimal HTML fragment that mimics the post-minification baseline. Mirrors
// the structure index.html ships: <html lang>, canonical, content-language,
// hreflang + x-default, og:locale + og:locale:alternate, og:* / twitter:*
// meta with content tags, WebApplication JSON-LD anchored by id,
// one data-i18n element, one data-i18n-attr element.
// Kept here (not in a fixture file) so a single test can verify all rewrites.
function buildMinimalBaseline(jsonLdTags = { open: "script", close: "script" }): string {
    return [
        '<!doctype html><html lang="en"><head>',
        '<link href="https://everydashcam.app/" rel="canonical">',
        '<meta content="en-US" http-equiv="content-language">',
        // hreflang block - emitted into the baseline by dynamic-baseline.
        renderSeoAlternates(),
        // og + twitter
        '<meta content="https://everydashcam.app/" property="og:url">',
        '<meta content="Old EN title" property="og:title">',
        '<meta content="Old EN description" property="og:description">',
        '<meta content="https://everydashcam.app/og-cover.png" property="og:image">',
        '<meta content="en_US" property="og:locale">',
        '<meta content="ru_RU" property="og:locale:alternate">',
        '<meta content="de_DE" property="og:locale:alternate">',
        '<meta name="twitter:title" content="Old EN title">',
        '<meta name="twitter:description" content="Old EN twitter">',
        '<meta name="twitter:image" content="https://everydashcam.app/og-cover.png">',
        // WebApplication JSON-LD with explicit id
        `<${jsonLdTags.open} id="webapp-jsonld" type="application/ld+json">{"@context":"https://schema.org","@type":"WebApplication","description":"OLD EN","url":"https://everydashcam.app/","inLanguage":["en","ru"],"featureList":["x"]}</${jsonLdTags.close}>`,
        `<${jsonLdTags.open} id="website-jsonld" type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","@id":"https://everydashcam.app/#website","name":"everydashcam","url":"https://everydashcam.app/"}</${jsonLdTags.close}>`,
        "</head><body>",
        '<h1 data-i18n="page.title">EN literal</h1>',
        '<meta content="EN-only-fallback" data-i18n-attr="content:meta.description" name="description">',
        // i18n dictionary data island - empty in the baseline, filled per locale.
        '<script id="dc-i18n" type="application/json"></script>',
        "</body></html>",
    ].join("");
}

describe("applyLocale", () => {
    const ru = getPrerenderLocales().find((l) => l.seo.lang === "ru");
    if (!ru) throw new Error("test setup: ru locale missing from getPrerenderLocales");

    const out = applyLocale(buildMinimalBaseline(), ru, {});

    it("flips <html lang> to the target locale", () => {
        expect(out).toContain('<html data-prerendered lang="ru">');
    });

    it("rewrites canonical to the self-referencing locale URL", () => {
        expect(out).toMatch(/<link[^>]*href="https:\/\/everydashcam\.app\/ru\/"[^>]*rel="canonical"/);
    });

    it("rewrites og:url to the self-referencing locale URL", () => {
        expect(out).toMatch(/<meta[^>]*content="https:\/\/everydashcam\.app\/ru\/"[^>]*property="og:url"/);
    });

    it("rewrites content-language to BCP47 hyphen form", () => {
        expect(out).toMatch(/<meta[^>]*content="ru-RU"[^>]*http-equiv="content-language"/);
    });

    it("rewrites og:locale to the BCP47 underscore form for self", () => {
        expect(out).toMatch(/<meta[^>]*content="ru_RU"[^>]*property="og:locale">/);
    });

    it("rebuilds og:locale:alternate listing N-1 other locales (no self)", () => {
        const alts = [...out.matchAll(/<meta[^>]*property="og:locale:alternate"[^>]*>/g)];
        const indexable = getIndexableSeoLocales();
        expect(alts.length).toBe(indexable.length - 1);
        // self (ru_RU) must not appear in alternates
        expect(alts.every((m) => !m[0].includes("ru_RU"))).toBe(true);
        // every other locale must appear once
        for (const loc of indexable) {
            if (loc.lang === "ru") continue;
            expect(alts.some((m) => m[0].includes(loc.ogLocale))).toBe(true);
        }
    });

    it("preserves the baseline hreflang cluster + x-default", () => {
        const links = [...out.matchAll(/<link[^>]*\bhreflang="([^"]+)"[^>]*>/g)];
        const hreflangs = links.map((m) => m[1]);
        // every hreflang code (generic aliases included) appears exactly once
        for (const loc of getIndexableSeoLocales()) {
            for (const code of getHreflangCodes(loc)) {
                expect(hreflangs.filter((h) => h === code).length, `code ${code}`).toBe(1);
            }
        }
        expect(hreflangs).toContain("x-default");
    });

    it("generic pt alias link targets the same URL as the pt-BR link", () => {
        const links = [...out.matchAll(/<link[^>]*\bhreflang="([^"]+)"[^>]*\bhref="([^"]+)"[^>]*>/g)].map((m) => [m[1], m[2]] as const);
        const byCode = new Map(links);
        expect(byCode.get("pt")).toBeDefined();
        expect(byCode.get("pt")).toBe(byCode.get("pt-BR"));
    });

    it("rewrites WebApplication JSON-LD description, url, inLanguage, featureList", () => {
        const match = /<script[^>]*id="webapp-jsonld"[^>]*>([\s\S]*?)<\/script>/.exec(out);
        expect(match).not.toBeNull();
        const payload = JSON.parse(match![1]!);
        expect(payload.name).toBe("DashBase");
        expect(payload.description).toBe(ru.dict["meta.description"]);
        expect(payload.url).toBe("https://everydashcam.app/ru/");
        expect(payload["@id"]).toBe("https://everydashcam.app/#webapp");
        expect(payload.isPartOf).toEqual({ "@id": "https://everydashcam.app/#website" });
        expect(payload.inLanguage).toEqual(getIndexableSeoLocales().map((l) => l.hreflang));
        // featureList: existing capability entries are preserved verbatim, a
        // single "vendor support" entry is appended/rewritten from SUPPORTED_BRANDS.
        expect(payload.featureList).toContain("x");
        const vendorLine = payload.featureList.find((s: unknown) => typeof s === "string" && s.endsWith("vendor support"));
        expect(vendorLine).toBeDefined();
        // Vendor line must include the full SUPPORTED_BRANDS list.
        expect(vendorLine).toMatch(/70mai.*Viofo.*BlackVue.*Vantrue.*Thinkware.*REDTIGER.*Botslab.*DATAKAM/);
    });

    it("keeps WebSite JSON-LD on the locale's canonical origin", () => {
        const match = /<script[^>]*id="website-jsonld"[^>]*>([\s\S]*?)<\/script>/.exec(out);
        expect(match).not.toBeNull();
        const payload = JSON.parse(match![1]!);
        expect(payload["@id"]).toBe("https://everydashcam.app/#website");
        expect(payload.url).toBe("https://everydashcam.app/");
        expect(payload.name).toBe("DashBase");
    });

    it("moves every site URL, publisher included, to the configured origin", () => {
        vi.stubEnv("DASHBASE_PUBLIC_ORIGIN", "https://dashcam.example.test");
        const publisher = /<script id="org-jsonld"[\s\S]*?<\/script>/.exec(readFileSync("index.html", "utf8"))![0];
        const built = applyLocale(
            buildMinimalBaseline().replace("</head>", () => `${publisher}</head>`),
            ru,
            {},
        );
        expect(built).not.toContain("https://everydashcam.app");
        const organization = JSON.parse(/<script[^>]*id="org-jsonld"[^>]*>([\s\S]*?)<\/script>/.exec(built)![1]!);
        expect(organization).toMatchObject({
            "@id": "https://dashcam.example.test/#organization",
            url: "https://dashcam.example.test/",
            logo: "https://dashcam.example.test/favicon-512.png",
        });
    });

    it("replaces data-i18n textContent with dictionary value", () => {
        // The h1 carried "EN literal" in the baseline; for ru it must be the
        // dict's page.title (which we don't hardcode here, just assert non-EN).
        expect(out).not.toContain("EN literal</h1>");
        expect(out).toContain(`>${ru.dict["page.title"]}</h1>`);
    });

    it("applies the OG description override to og:description / twitter:description", () => {
        // og:description / twitter:description must end up as the locale's
        // purpose-built social-card copy (OG_OVERRIDES for ru), not the generic
        // dict["meta.description"]. ru has an override, so the two differ.
        expect(ru.ogDescription).not.toBe(ru.dict["meta.description"]);
        expect(out).toContain(`content="${ru.ogDescription}" property="og:description"`);
        expect(out).toContain(`name="twitter:description" content="${ru.twitterDescription}"`);
    });

    it("OG override wins even when og:description carries data-i18n-attr (swap-order regression guard)", () => {
        // Reproduces the index.html shape that caused the bug: og:description with
        // data-i18n-attr="content:meta.description". The data-i18n-attr swap runs
        // first and rewrites content to dict["meta.description"]; the OG override
        // must run AFTER it and win. If the override ever moves back before the
        // swap, content reverts to meta.description and this assertion fails.
        const baseline = buildMinimalBaseline().replace('<meta content="Old EN description" property="og:description">', '<meta content="Old EN description" property="og:description" data-i18n-attr="content:meta.description">');
        const localized = applyLocale(baseline, ru, {});
        expect(localized).toContain(`content="${ru.ogDescription}" property="og:description"`);
    });

    it.each(["primary", "mirror"] as const)("respects the %s profile when options.noIndex is false or omitted", (profile) => {
        vi.stubEnv("DEPLOYMENT_PROFILE", profile);
        vi.stubEnv("SEO_CUTOVER", "0");
        vi.stubEnv("SEO_MIRROR_CONFIG", JSON.stringify({ origin: "https://mirror.example.test", localeSegments: ["de"], rootLocaleSegment: "de" }));
        for (const options of [{}, { noIndex: false }]) {
            const localized = applyLocale(buildMinimalBaseline(), ru, options);
            expect(localized.includes('name="robots" content="noindex, nofollow"')).toBe(profile === "mirror");
            expect(localized.includes('name="robots" content="max-image-preview:large"')).toBe(profile === "primary");
        }
    });

    it("injects noindex meta-robots when options.noIndex is true", () => {
        const withNoIndex = applyLocale(buildMinimalBaseline(), ru, { noIndex: true });
        expect(withNoIndex).toMatch(/<head><meta name="robots" content="noindex, nofollow">/);
    });
});

describe("applyLocale on default (en) locale", () => {
    const en = getPrerenderLocales().find((l) => l.seo.lang === "en");
    if (!en) throw new Error("test setup: en locale missing");

    it("canonical points at /en/, the English locale's home", () => {
        const out = applyLocale(buildMinimalBaseline(), en, {});
        expect(out).toMatch(/<link[^>]*href="https:\/\/everydashcam\.app\/en\/"[^>]*rel="canonical"/);
    });

    it("hreflang x-default points at the default locale's home (/en/), not at the root stub", () => {
        const out = applyLocale(buildMinimalBaseline(), en, {});
        // Uniform "English variant" x-default policy - homepage hreflang
        // x-default targets /en/ same as sub-page x-default targets
        // the same page. Earlier policy pointed homepage x-default
        // at "/", which is a content-less redirect stub and a poor
        // fallback target for crawlers that follow x-default.
        expect(out).toMatch(/<link[^>]*hreflang="x-default"[^>]*href="https:\/\/everydashcam\.app\/en\/"/);
    });
});

describe("mirror JSON-LD ownership", () => {
    const de = getPrerenderLocales().find((locale) => locale.seo.lang === "de");
    if (!de) throw new Error("test setup: de locale missing");

    it.each([
        { open: "script", close: "script" },
        { open: "SCRIPT", close: "script" },
        { open: "script", close: "SCRIPT" },
        { open: "ScRiPt", close: "sCrIpT" },
    ])("rewrites linked JSON-LD inside <$open> and </$close> for the locale and canonical origin", (tags) => {
        vi.stubEnv("DEPLOYMENT_PROFILE", "mirror");
        vi.stubEnv("SEO_CUTOVER", "1");
        vi.stubEnv(
            "SEO_MIRROR_CONFIG",
            JSON.stringify({
                origin: "https://mirror.example.test",
                localeSegments: ["de"],
                rootLocaleSegment: "de",
            }),
        );

        const out = applyLocale(buildMinimalBaseline(tags), de, {});
        const webappMatch = /<script[^>]*id="webapp-jsonld"[^>]*>([\s\S]*?)<\/script>/i.exec(out);
        const websiteMatch = /<script[^>]*id="website-jsonld"[^>]*>([\s\S]*?)<\/script>/i.exec(out);
        expect(webappMatch).not.toBeNull();
        expect(websiteMatch).not.toBeNull();
        const webapp = JSON.parse(webappMatch![1]!);
        const website = JSON.parse(websiteMatch![1]!);
        expect(webapp["@id"]).toBe("https://mirror.example.test/#webapp");
        expect(webapp.description).toBe(de.dict["meta.description"]);
        expect(webapp.url).toBe("https://mirror.example.test/de/");
        expect(webapp.isPartOf).toEqual({ "@id": "https://mirror.example.test/#website" });
        expect(website["@id"]).toBe("https://mirror.example.test/#website");
        expect(website.url).toBe("https://mirror.example.test/");
    });
});

describe("regional page emitters", () => {
    const regionalOrigin = "https://regional.example.test";
    const primaryOrigin = "https://everydashcam.app";
    const locales = getIndexableSeoLocales();

    function configure(profile: "primary" | "mirror"): void {
        vi.stubEnv("DEPLOYMENT_PROFILE", profile);
        vi.stubEnv("SEO_CUTOVER", "1");
        vi.stubEnv(
            "SEO_MIRROR_CONFIG",
            JSON.stringify({
                origin: regionalOrigin,
                rootLocaleSegment: "de",
                localeSegments: locales.map((locale) => locale.urlSegment),
                regionalHreflangs: Object.fromEntries(locales.map((locale) => [locale.urlSegment, `${locale.lang === "zh" ? "zh-Hans" : locale.lang}-CA`])),
            }),
        );
    }

    function graph(html: string): Record<string, string> {
        return Object.fromEntries([...html.matchAll(/<link\b[^>]*hreflang="([^"]+)"[^>]*href="([^"]+)"[^>]*>/g)].map((match) => [match[1]!, match[2]!]));
    }

    function render(path: string): string {
        const home = getPrerenderLocales().find((locale) => path === `/${locale.seo.urlSegment}/`);
        if (home) return applyLocale(buildMinimalBaseline(), home, {});
        throw new Error(`unrecognized test route ${path}`);
    }

    it.each(["/de/", "/ru/", "/en/"])("emits reciprocal regional search signals for %s", (path) => {
        configure("primary");
        const primary = render(path);
        const primaryGraph = graph(primary);
        configure("mirror");
        const mirror = render(path);
        expect(graph(mirror)).toEqual(primaryGraph);
        expect(primaryGraph["x-default"]).toBe(`${primaryOrigin}${path.replace(/^\/[^/]+\//, "/en/")}`);
        for (const [html, origin] of [
            [primary, primaryOrigin],
            [mirror, regionalOrigin],
        ]) {
            const canonicalTag = html!.match(/<link\b[^>]*rel="canonical"[^>]*>/)?.[0];
            expect(canonicalTag).toContain(`href="${origin}${path}"`);
            const ogTag = html!.match(/<meta\b[^>]*property="og:url"[^>]*>/)?.[0];
            expect(ogTag).toContain(`content="${origin}${path}"`);
            expect(html).not.toMatch(/name="(?:robots|googlebot|yandex)"[^>]*content="[^"]*noindex/);
            for (const script of html!.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
                const payload = JSON.parse(script[1]!);
                if (payload["@type"] === "WebApplication") expect(payload.url).toBe(`${origin}${path}`);
            }
        }
    });
});

// Throw-on-missing-anchor guards. Each rewrite function in seo-prerender uses
// a specific anchor in the baseline HTML; if the anchor disappears the rewrite
// would silently degrade SEO. Plugins throw instead - these tests pin that
// contract.
describe("applyLocale throws when baseline is missing required anchors", () => {
    const ru = getPrerenderLocales().find((l) => l.seo.lang === "ru");
    if (!ru) throw new Error("test setup: ru locale missing");

    function baselineWithout(...removeRes: RegExp[]): string {
        let html = buildMinimalBaseline();
        for (const re of removeRes) html = html.replace(re, "");
        return html;
    }

    it("throws when hreflang block is absent", () => {
        // Note: don't put `\b` after the closing quote of "alternate" - that
        // boundary doesn't match (both `"` and the following space are
        // non-word chars). The applyLocale regex itself has the same fix.
        const html = baselineWithout(/<link[^>]*\brel="alternate"[^>]*\bhreflang="[^"]+"[^>]*>/gi);
        expect(() => applyLocale(html, ru, {})).toThrow(/hreflang/);
    });

    it("throws when og:locale:alternate tags are absent", () => {
        const html = baselineWithout(/<meta[^>]*\bproperty="og:locale:alternate"[^>]*>/gi);
        expect(() => applyLocale(html, ru, {})).toThrow(/og:locale:alternate/);
    });

    it('throws when <script id="webapp-jsonld"> is absent', () => {
        const html = buildMinimalBaseline().replace(/<script[^>]*id="webapp-jsonld"[^>]*>[\s\S]*?<\/script>/, "");
        expect(() => applyLocale(html, ru, {})).toThrow(/webapp-jsonld/);
    });

    it('throws when <script id="website-jsonld"> is absent', () => {
        const html = buildMinimalBaseline().replace(/<script[^>]*id="website-jsonld"[^>]*>[\s\S]*?<\/script>/, "");
        expect(() => applyLocale(html, ru, {})).toThrow(/website-jsonld/);
    });

    it('throws when the <script id="dc-i18n"> data island is absent', () => {
        const html = buildMinimalBaseline().replace(/<script[^>]*id="dc-i18n"[^>]*>[\s\S]*?<\/script>/, "");
        expect(() => applyLocale(html, ru, {})).toThrow(/dc-i18n/);
    });
});

describe("applyLocale bakes the i18n dictionary island", () => {
    const ru = getPrerenderLocales().find((l) => l.seo.lang === "ru");
    if (!ru) throw new Error("test setup: ru locale missing");

    it("round-trips the complete dictionary and escapes script-closing values", () => {
        const dict = { ...ru.dict, "buckets.today": "</script><img src=x>" };
        const out = applyLocale(buildMinimalBaseline(), { ...ru, dict }, {});
        const match = out.match(/<script[^>]*id="dc-i18n"[^>]*>([\s\S]*?)<\/script>/);
        expect(match, "dc-i18n island must be present after applyLocale").not.toBeNull();
        expect(match![1]).not.toContain("<");
        expect(JSON.parse(match![1]!)).toEqual(dict);
    });
});

// rewriteFeatureList is exercised indirectly through applyLocale on
// baselines with various featureList shapes. Tests the contract: vendor
// support entries are rewritten to the current SUPPORTED_BRANDS list,
// duplicates are dropped, capability entries survive, non-Array → single
// brands line, missing entry → appended.
describe("WebApplication featureList rewriting", () => {
    const ru = getPrerenderLocales().find((l) => l.seo.lang === "ru");
    if (!ru) throw new Error("test setup: ru locale missing");

    function baselineWithFeatureList(featureList: unknown): string {
        const jsonLd = {
            "@context": "https://schema.org",
            "@type": "WebApplication",
            description: "OLD",
            url: "https://everydashcam.app/",
            inLanguage: ["en"],
            featureList,
        };
        return buildMinimalBaseline().replace(/<script[^>]*id="webapp-jsonld"[^>]*>[\s\S]*?<\/script>/, `<script id="webapp-jsonld" type="application/ld+json">${JSON.stringify(jsonLd)}</script>`);
    }

    function getFeatureList(out: string): unknown[] {
        const m = /<script[^>]*id="webapp-jsonld"[^>]*>([\s\S]*?)<\/script>/.exec(out);
        if (!m) throw new Error("no webapp-jsonld in output");
        return JSON.parse(m[1]!).featureList;
    }

    it("preserves capability entries and rewrites the vendor-support line", () => {
        const out = applyLocale(baselineWithFeatureList(["Plays MP4", "GPS map", "old vendor list vendor support"]), ru, {});
        const fl = getFeatureList(out);
        expect(fl).toContain("Plays MP4");
        expect(fl).toContain("GPS map");
        const vendorLine = fl.find((s): s is string => typeof s === "string" && s.endsWith("vendor support"));
        expect(vendorLine).toContain(getAllBrandsCommaSeparated());
        expect(fl.length).toBe(3); // no append, replaced in place
    });

    it("deduplicates multiple vendor-support entries", () => {
        const out = applyLocale(baselineWithFeatureList(["A vendor support", "B vendor support"]), ru, {});
        const fl = getFeatureList(out);
        // Only ONE vendor-support line should remain (deduped).
        const vendorLines = fl.filter((s): s is string => typeof s === "string" && s.endsWith("vendor support"));
        expect(vendorLines.length).toBe(1);
    });

    it("is case-insensitive for vendor-support suffix", () => {
        const out = applyLocale(baselineWithFeatureList(["X VENDOR SUPPORT"]), ru, {});
        const fl = getFeatureList(out);
        // Mixed-case entry should be replaced (not appended-to).
        expect(fl.length).toBe(1);
        expect(fl[0]).toContain(getAllBrandsCommaSeparated());
    });

    it("appends a vendor-support entry when none exists", () => {
        const out = applyLocale(baselineWithFeatureList(["Plays MP4", "GPS map"]), ru, {});
        const fl = getFeatureList(out);
        expect(fl.length).toBe(3);
        expect(fl[fl.length - 1]).toContain(getAllBrandsCommaSeparated());
    });

    it("returns single-entry list when featureList is not an array", () => {
        const out = applyLocale(baselineWithFeatureList("not an array"), ru, {});
        const fl = getFeatureList(out);
        expect(fl.length).toBe(1);
        expect(fl[0]).toContain(getAllBrandsCommaSeparated());
    });

    it("preserves non-string entries unchanged (schema.org allows objects)", () => {
        const out = applyLocale(baselineWithFeatureList([{ "@type": "Thing", name: "Capability" }, "A vendor support"]), ru, {});
        const fl = getFeatureList(out);
        // Non-string entry should survive.
        const obj = fl.find((e) => typeof e === "object" && e !== null);
        expect(obj).toEqual({ "@type": "Thing", name: "Capability" });
    });
});

// dynamic-baseline plugin: unit-test the transformIndexHtml handler directly.
// The handler is a pure function of the input HTML, so we can call it via
// the Plugin object and assert on its output.
describe("dynamic-baseline transformIndexHtml", () => {
    const plugin = dynamicBaselinePlugin();

    function runHandler(html: string): string {
        const t = plugin.transformIndexHtml;
        if (typeof t !== "object" || t === null || !("handler" in t)) {
            throw new Error("test setup: transformIndexHtml is not the object-with-handler form");
        }
        // The handler reads ctx.path so the cloud shell can skip editor placeholders.
        const result = (t.handler as (h: string, ctx: { path: string }) => string | Promise<string>)(html, {
            path: "/index.html",
        });
        if (typeof result !== "string") {
            throw new Error("test setup: handler returned non-string (Promise?)");
        }
        return result;
    }

    const MIN_BASELINE = ["<html><head>", "<script>var K=__DC_LANGS__;</script>", "<!--__DC_HREFLANG__-->", '<meta property="og:locale" content="en_US">', "<!--__DC_OG_LOCALE_ALTERNATES__-->", "</head></html>"].join("");

    it("replaces __DC_LANGS__ with JSON array of locale codes", () => {
        const out = runHandler(MIN_BASELINE);
        expect(out).not.toContain("__DC_LANGS__");
        // Output should contain a JSON array with all locale codes.
        for (const loc of SEO_LOCALES) {
            expect(out).toContain(`"${loc.lang}"`);
        }
    });

    it("expands hreflang marker to the full graph + x-default, generic aliases included", () => {
        const out = runHandler(MIN_BASELINE);
        expect(out).not.toContain("<!--__DC_HREFLANG__-->");
        for (const loc of getIndexableSeoLocales()) {
            for (const code of getHreflangCodes(loc)) {
                expect(out).toContain(`hreflang="${code}"`);
            }
        }
        expect(out).toContain('hreflang="x-default"');
    });

    it("expands og:locale:alternate marker to N-1 locales (skips default)", () => {
        const out = runHandler(MIN_BASELINE);
        expect(out).not.toContain("<!--__DC_OG_LOCALE_ALTERNATES__-->");
        // og:locale:alternate cluster covers every NON-default indexable locale.
        for (const loc of getIndexableSeoLocales()) {
            if (loc.urlSegment === "") continue;
            expect(out).toContain(`content="${loc.ogLocale}"`);
        }
    });

    it("throws when __DC_LANGS__ placeholder is missing", () => {
        const html = MIN_BASELINE.replace("__DC_LANGS__", "[]");
        expect(() => runHandler(html)).toThrow(/__DC_LANGS__/);
    });

    it("throws when __DC_HREFLANG__ marker is missing", () => {
        const html = MIN_BASELINE.replace("<!--__DC_HREFLANG__-->", "");
        expect(() => runHandler(html)).toThrow(/__DC_HREFLANG__/);
    });

    it("throws when __DC_OG_LOCALE_ALTERNATES__ marker is missing", () => {
        const html = MIN_BASELINE.replace("<!--__DC_OG_LOCALE_ALTERNATES__-->", "");
        expect(() => runHandler(html)).toThrow(/__DC_OG_LOCALE_ALTERNATES__/);
    });

    it("throws when an unknown __DC_ token survives expansion (vocabulary drift)", () => {
        const html = `${MIN_BASELINE}<!--__DC_FUTURE_PLACEHOLDER__-->`;
        expect(() => runHandler(html)).toThrow(/__DC_/);
    });
});

// JSON-LD payloads are embedded inside <script type="application/ld+json">.
// JSON.stringify alone does NOT escape "</script>" inside string values, so if
// a dict ever contains that literal, the embedded payload
// would prematurely close the script tag and break the page. stringifyJsonLd
// is the defensive wrapper; verify it does the right thing.
describe("stringifyJsonLd", () => {
    it("escapes < to keep </script> from breaking out of the surrounding tag", () => {
        const out = stringifyJsonLd({ name: "broken </script><img onerror=alert(1)>" });
        expect(out).not.toContain("</script>");
        expect(out).toContain("\\u003c/script>");
    });

    it("escapes every < occurrence, not just the first", () => {
        const out = stringifyJsonLd({ a: "<b>", c: "<d>" });
        expect(out.includes("<")).toBe(false);
    });

    it("round-trips through JSON.parse to the original value", () => {
        const value = { name: "</script>", arr: ["<x>", "y"] };
        const out = stringifyJsonLd(value);
        expect(JSON.parse(out)).toEqual(value);
    });

    it("leaves payloads without < untouched (still valid JSON)", () => {
        const out = stringifyJsonLd({ "@context": "https://schema.org", name: "70mai" });
        expect(out).toBe('{"@context":"https://schema.org","name":"70mai"}');
    });
});

describe("localized template invariants", () => {
    const locale = getPrerenderLocales().find((item) => item.seo.lang === "ru")!;
    it.each([
        ['<h1 data-i18n="page.title">EN literal</h1>', '<h1 data-i18n="page.title"><span>nested</span></h1>'],
        ['data-i18n="page.title"', "data-i18n='page.title'"],
        ['data-i18n="page.title"', 'data-i18n="unknown.key"'],
        ['data-i18n-attr="content:meta.description"', "data-i18n-attr='content:meta.description'"],
        ['data-i18n-attr="content:meta.description"', 'data-i18n-attr="content"'],
        ['data-i18n-attr="content:meta.description"', 'data-i18n-attr="content:unknown.key"'],
    ])("rejects untranslated or malformed markers (%s)", (before, after) => {
        expect(() => applyLocale(buildMinimalBaseline().replace(before, after), locale, {})).toThrow(/data-i18n/);
    });
    it.each([0, 2])("requires exactly one canonical anchor (%s present)", (count) => {
        const anchor = '<link href="https://everydashcam.app/" rel="canonical">';
        expect(() => applyLocale(buildMinimalBaseline().replace(anchor, anchor.repeat(count)), locale, {})).toThrow(/SEO anchor/);
    });
});
