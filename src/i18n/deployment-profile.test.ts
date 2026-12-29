import { describe, expect, it } from "vitest";
import {
    DEFAULT_PRIMARY_ORIGIN,
    canonicalLocaleUrl,
    canonicalProfileForLocale,
    currentSiteOrigin,
    localeNeedsYandexNoIndex,
    mirrorRootLocaleSegment,
    parseDeploymentProfile,
    profileOwnsLocale,
    profileRequiresGlobalNoIndex,
    resolveSeoDeploymentContext,
    searchIndexingMeta,
    type SeoDeploymentContext,
} from "../../vite-plugins/deployment-profile.js";
import { buildSeoAlternates } from "../../vite-plugins/seo-alternates.js";
import { getIndexableSeoLocales, getSeoLocaleByLang } from "./seo-config.js";

const mirror = {
    origin: "https://mirror.example.test",
    localeSegments: ["de"],
    rootLocaleSegment: "de",
} as const;
const primaryBefore: SeoDeploymentContext = { profile: "primary", primaryOrigin: DEFAULT_PRIMARY_ORIGIN, seoCutover: false, mirror };
const mirrorBefore: SeoDeploymentContext = { profile: "mirror", primaryOrigin: DEFAULT_PRIMARY_ORIGIN, seoCutover: false, mirror };
const primaryAfter: SeoDeploymentContext = { profile: "primary", primaryOrigin: DEFAULT_PRIMARY_ORIGIN, seoCutover: true, mirror };
const mirrorAfter: SeoDeploymentContext = { profile: "mirror", primaryOrigin: DEFAULT_PRIMARY_ORIGIN, seoCutover: true, mirror };
const en = getSeoLocaleByLang("en")!;
const mirrored = getSeoLocaleByLang("de")!;

describe("deployment profile", () => {
    it("defaults to primary and rejects unknown values", () => {
        expect(parseDeploymentProfile(undefined)).toBe("primary");
        expect(parseDeploymentProfile("primary")).toBe("primary");
        expect(parseDeploymentProfile("mirror")).toBe("mirror");
        expect(() => parseDeploymentProfile("regional")).toThrow(/DEPLOYMENT_PROFILE/);
    });

    it("reads mirror ownership only from build-time JSON", () => {
        expect(
            resolveSeoDeploymentContext({
                DEPLOYMENT_PROFILE: "mirror",
                SEO_CUTOVER: "1",
                SEO_MIRROR_CONFIG: JSON.stringify(mirror),
            }),
        ).toEqual(mirrorAfter);
        expect(() => resolveSeoDeploymentContext({ DEPLOYMENT_PROFILE: "mirror" })).toThrow(/SEO_MIRROR_CONFIG/);
    });

    it("rejects malformed origins, unknown locales and ambiguous cutover values", () => {
        expect(() =>
            resolveSeoDeploymentContext({
                DEPLOYMENT_PROFILE: "mirror",
                SEO_MIRROR_CONFIG: JSON.stringify({ ...mirror, origin: "https://mirror.example.test/path" }),
            }),
        ).toThrow(/origin/);
        expect(() =>
            resolveSeoDeploymentContext({
                DEPLOYMENT_PROFILE: "mirror",
                SEO_MIRROR_CONFIG: JSON.stringify({
                    ...mirror,
                    localeSegments: ["not-a-shipped-locale"],
                    rootLocaleSegment: "not-a-shipped-locale",
                }),
            }),
        ).toThrow(/unknown URL segments/);
        expect(() => resolveSeoDeploymentContext({ SEO_CUTOVER: "yes" })).toThrow(/SEO_CUTOVER/);
    });

    it("keeps every canonical on primary until cutover", () => {
        expect(canonicalLocaleUrl(en, "", mirrorBefore)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/`);
        expect(canonicalLocaleUrl(mirrored, "cameras/70mai/", mirrorBefore)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/de/cameras/70mai/`);
        expect(profileRequiresGlobalNoIndex(mirrorBefore)).toBe(true);
        expect(profileRequiresGlobalNoIndex(primaryBefore)).toBe(false);
    });

    it("moves only configured locale segments after cutover", () => {
        expect(canonicalLocaleUrl(mirrored, "", primaryAfter)).toBe(`${mirror.origin}/de/`);
        expect(canonicalLocaleUrl(en, "", mirrorAfter)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/`);
        expect(canonicalProfileForLocale(mirrored, primaryAfter)).toBe("mirror");
        expect(canonicalProfileForLocale(en, mirrorAfter)).toBe("primary");
    });

    it("assigns reciprocal Yandex noindex only to the duplicate profile", () => {
        expect(profileOwnsLocale(mirrored, primaryAfter)).toBe(false);
        expect(localeNeedsYandexNoIndex(mirrored, primaryAfter)).toBe(true);
        expect(localeNeedsYandexNoIndex(en, primaryAfter)).toBe(false);
        expect(profileOwnsLocale(mirrored, mirrorAfter)).toBe(true);
        expect(localeNeedsYandexNoIndex(mirrored, mirrorAfter)).toBe(false);
        expect(localeNeedsYandexNoIndex(en, mirrorAfter)).toBe(true);
    });

    it("gets the mirror root locale from the private build config", () => {
        expect(mirrorRootLocaleSegment(mirrorAfter)).toBe("de");
    });
});

describe("configured primary origin", () => {
    const own = "https://dashcam.example.test";

    it("keeps the default origin when the variable is unset or empty", () => {
        for (const value of [undefined, "", "  "]) {
            expect(resolveSeoDeploymentContext({ DASHBASE_PUBLIC_ORIGIN: value }).primaryOrigin).toBe(DEFAULT_PRIMARY_ORIGIN);
        }
    });

    it("moves canonicals, alternates and the current site to the configured origin", () => {
        const context = resolveSeoDeploymentContext({ DASHBASE_PUBLIC_ORIGIN: `${own}/` });
        expect(currentSiteOrigin(context)).toBe(own);
        expect(canonicalLocaleUrl(en, "cameras/", context)).toBe(`${own}/en/cameras/`);
        expect(buildSeoAlternates("", [en, mirrored], context)).toEqual({ alternates: { en: `${own}/en/`, de: `${own}/de/` }, xDefaultUrl: `${own}/en/` });
    });

    it("accepts a plain HTTP origin for private installations", () => {
        expect(resolveSeoDeploymentContext({ DASHBASE_PUBLIC_ORIGIN: "http://localhost:8080" }).primaryOrigin).toBe("http://localhost:8080");
    });

    it.each(["dashcam.example.test", "https://dashcam.example.test/app", "https://dashcam.example.test?x=1", "https://user@dashcam.example.test", "ftp://dashcam.example.test"])("rejects %s", (value) => {
        expect(() => resolveSeoDeploymentContext({ DASHBASE_PUBLIC_ORIGIN: value })).toThrow(/DASHBASE_PUBLIC_ORIGIN/);
    });

    it("rejects a mirror on the configured primary origin", () => {
        expect(() => resolveSeoDeploymentContext({ DASHBASE_PUBLIC_ORIGIN: mirror.origin, SEO_MIRROR_CONFIG: JSON.stringify(mirror) })).toThrow(/must differ from the primary origin/);
    });
});

describe("regional deployment policy", () => {
    const locales = getIndexableSeoLocales();
    const regionalMirror = {
        origin: "https://regional.example.test",
        localeSegments: locales.map((locale) => locale.urlSegment),
        rootLocaleSegment: "de",
        regionalHreflangs: Object.fromEntries(locales.map((locale) => [locale.urlSegment, `${new Intl.Locale(locale.hreflang).language}${new Intl.Locale(locale.hreflang).script ? `-${new Intl.Locale(locale.hreflang).script}` : ""}-CA`])),
    };
    const context = (profile: "primary" | "mirror", seoCutover = true): SeoDeploymentContext => resolveSeoDeploymentContext({ DEPLOYMENT_PROFILE: profile, SEO_CUTOVER: String(seoCutover), SEO_MIRROR_CONFIG: JSON.stringify(regionalMirror) });
    const parse = (config: unknown) => resolveSeoDeploymentContext({ SEO_MIRROR_CONFIG: JSON.stringify(config) });

    it.each(["primary", "mirror"] as const)("keeps all %s locales self-canonical and indexable after regional cutover", (profile) => {
        const deployment = context(profile);
        const origin = profile === "primary" ? DEFAULT_PRIMARY_ORIGIN : regionalMirror.origin;
        for (const locale of locales) {
            expect(canonicalLocaleUrl(locale, "cameras/", deployment)).toBe(`${origin}/${locale.urlSegment}/cameras/`);
            expect(profileOwnsLocale(locale, deployment)).toBe(true);
            expect(localeNeedsYandexNoIndex(locale, deployment)).toBe(false);
            expect(searchIndexingMeta(locale, false, deployment)).not.toContain("noindex");
            expect(searchIndexingMeta(locale, true, deployment)).toContain("noindex, nofollow");
        }
        expect(profileRequiresGlobalNoIndex(deployment)).toBe(false);
    });

    it("keeps the mirror canary out of the search graph before cutover", () => {
        for (const profile of ["primary", "mirror"] as const) {
            const deployment = context(profile, false);
            expect(canonicalLocaleUrl(mirrored, "", deployment)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/de/`);
            expect(Object.values(buildSeoAlternates("", locales, deployment).alternates).every((url) => url.startsWith(`${DEFAULT_PRIMARY_ORIGIN}/`))).toBe(true);
            expect(searchIndexingMeta(mirrored, false, deployment).includes("noindex")).toBe(profile === "mirror");
        }
    });

    it("emits an identical graph on both hosts with primary aliases and regional pairs", () => {
        const primary = buildSeoAlternates("cameras/", locales, context("primary"));
        expect(buildSeoAlternates("cameras/", locales, context("mirror"))).toEqual(primary);
        expect(primary.xDefaultUrl).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/cameras/`);
        expect(primary.alternates.pt).toBe(`${DEFAULT_PRIMARY_ORIGIN}/pt/cameras/`);
        expect(primary.alternates["pt-BR"]).toBe(primary.alternates.pt);
        expect(primary.alternates["pt-CA"]).toBe(`${regionalMirror.origin}/pt/cameras/`);
        expect(primary.alternates["zh-Hans"]).toBe(`${DEFAULT_PRIMARY_ORIGIN}/zh/cameras/`);
        expect(primary.alternates["zh-Hans-CA"]).toBe(`${regionalMirror.origin}/zh/cameras/`);
        expect(primary.alternates.zh).toBeUndefined();
        expect(Object.keys(primary.alternates)).toHaveLength(locales.length * 2 + 1);
    });

    it("restricts both hosts to a page's published translations", () => {
        const { alternates, xDefaultUrl } = buildSeoAlternates("cameras/example/", [en, mirrored], context("mirror"));
        expect(Object.keys(alternates).sort()).toEqual(["de", "de-CA", "en", "en-CA"]);
        expect(xDefaultUrl).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/cameras/example/`);
        expect(() => buildSeoAlternates("", [mirrored], context("primary"))).toThrow(/default locale/);
    });

    it("preserves legacy ownership graphs and the standalone primary build", () => {
        const graph = buildSeoAlternates("", [en, mirrored], primaryAfter);
        expect(graph.alternates).toEqual({ en: `${DEFAULT_PRIMARY_ORIGIN}/en/`, de: `${mirror.origin}/de/` });
        expect(buildSeoAlternates("", [en, mirrored], mirrorAfter)).toEqual(graph);
        const standalone = resolveSeoDeploymentContext({});
        expect(canonicalLocaleUrl(mirrored, "", standalone)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/de/`);
        expect(buildSeoAlternates("", [en], standalone)).toEqual({ alternates: { en: `${DEFAULT_PRIMARY_ORIGIN}/en/` }, xDefaultUrl: `${DEFAULT_PRIMARY_ORIGIN}/en/` });
    });

    it("requires regionalHreflangs to match localeSegments with valid codes", () => {
        expect(parse(regionalMirror).mirror).toEqual(regionalMirror);
        const { zh: _zh, ...missing } = regionalMirror.regionalHreflangs;
        for (const config of [
            { ...regionalMirror, regionalHreflangs: null },
            { ...regionalMirror, regionalHreflangs: [] },
            { ...regionalMirror, regionalHreflangs: {} },
            { ...regionalMirror, regionalHreflangs: missing },
            { ...regionalMirror, regionalHreflangs: { ...regionalMirror.regionalHreflangs, extra: "en-US" } },
            { ...regionalMirror, localeSegments: ["en"], rootLocaleSegment: "en" },
            { ...regionalMirror, localeSegments: [...regionalMirror.localeSegments, "en"] },
        ]) {
            expect(() => parse(config)).toThrow(/regionalHreflangs|regional mode/);
        }
    });

    it("supports partial regional mode where only configured locales are self-canonical on the mirror", () => {
        const partialMirror = {
            origin: "https://regional.example.test",
            localeSegments: ["de"],
            rootLocaleSegment: "de",
            regionalHreflangs: { de: "de-CA" },
        };
        const primary = resolveSeoDeploymentContext({
            DEPLOYMENT_PROFILE: "primary",
            SEO_CUTOVER: "1",
            SEO_MIRROR_CONFIG: JSON.stringify(partialMirror),
        });
        const mirrorCtx = resolveSeoDeploymentContext({
            DEPLOYMENT_PROFILE: "mirror",
            SEO_CUTOVER: "1",
            SEO_MIRROR_CONFIG: JSON.stringify(partialMirror),
        });

        expect(canonicalLocaleUrl(mirrored, "cameras/", primary)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/de/cameras/`);
        expect(canonicalLocaleUrl(mirrored, "cameras/", mirrorCtx)).toBe(`${partialMirror.origin}/de/cameras/`);
        expect(profileOwnsLocale(mirrored, primary)).toBe(true);
        expect(profileOwnsLocale(mirrored, mirrorCtx)).toBe(true);
        expect(localeNeedsYandexNoIndex(mirrored, primary)).toBe(false);
        expect(localeNeedsYandexNoIndex(mirrored, mirrorCtx)).toBe(false);

        expect(canonicalLocaleUrl(en, "cameras/", primary)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/cameras/`);
        expect(canonicalLocaleUrl(en, "cameras/", mirrorCtx)).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/cameras/`);
        expect(profileOwnsLocale(en, primary)).toBe(true);
        expect(profileOwnsLocale(en, mirrorCtx)).toBe(false);
        expect(localeNeedsYandexNoIndex(en, primary)).toBe(false);
        expect(localeNeedsYandexNoIndex(en, mirrorCtx)).toBe(true);
        expect(searchIndexingMeta(en, false, mirrorCtx)).toContain('name="yandex" content="noindex"');
        expect(searchIndexingMeta(mirrored, false, mirrorCtx)).not.toContain("noindex");

        const primaryGraph = buildSeoAlternates("cameras/example/", [en, mirrored], primary);
        expect(buildSeoAlternates("cameras/example/", [en, mirrored], mirrorCtx)).toEqual(primaryGraph);
        expect(primaryGraph.alternates).toEqual({
            en: `${DEFAULT_PRIMARY_ORIGIN}/en/cameras/example/`,
            de: `${DEFAULT_PRIMARY_ORIGIN}/de/cameras/example/`,
            "de-CA": `${partialMirror.origin}/de/cameras/example/`,
        });
        expect(primaryGraph.xDefaultUrl).toBe(`${DEFAULT_PRIMARY_ORIGIN}/en/cameras/example/`);
    });

    it.each(["de", "de-ca", "de-XX", "de-EU", "de-UK", "de-AC", "de-XK", "de-419", "de-Latn-CA", "en-CA", "de-CA-u-ca-gregory"])("rejects invalid language, script or region in %s", (code) => {
        expect(() => parse({ ...regionalMirror, regionalHreflangs: { ...regionalMirror.regionalHreflangs, de: code } })).toThrow(/regionalHreflangs/);
    });

    it("rejects missing or changed Chinese script and codes already claimed by primary", () => {
        for (const code of ["zh-CA", "zh-Hant-CA"]) {
            expect(() => parse({ ...regionalMirror, regionalHreflangs: { ...regionalMirror.regionalHreflangs, zh: code } })).toThrow(/language and script/);
        }
        expect(() => parse({ ...regionalMirror, regionalHreflangs: { ...regionalMirror.regionalHreflangs, pt: "pt-BR" } })).toThrow(/duplicate hreflang/);
        expect(() => buildSeoAlternates("", [en, en], context("mirror"))).toThrow(/duplicate hreflang/);
    });
});
