// Generates dist/_redirects for Cloudflare Pages. The _redirects file is a
// static config that CF Pages reads on deploy and applies as edge-level
// 301/302/308 redirects and 200 proxies - NOT a Pages Function (which we
// cannot use on the current plan). Format docs:
// https://developers.cloudflare.com/pages/configuration/redirects/
//
// Why this exists: retired locales no longer build, but their URLs sit in search
// indexes and bookmarks, so a server-side 301 keeps them resolvable.
//
// Pages with no _redirects line:
//
//   The site root "/" is NOT in _redirects: it serves a JS stub that resolves
//   the visitor's preferred locale and redirects via location.replace.
//   _redirects could only do a static 302 to one locale, which would defeat
//   the purpose.
//
//   The camera, comparison and guide pages are gone without a successor. Their
//   URLs, and the older ones that used to redirect to them, answer 404.
//
// Mirror hosts on Object Storage:
//
//   Object Storage ignores _redirects. A mirror build also writes the same
//   legacy redirects as bucket website settings, which the operator applies
//   by hand (see the delivery repository). Object Storage allows at most 50
//   routing rules and applies the LAST matching rule, so page families that
//   share a source and destination prefix become one prefix rule, and the
//   build proves that the compact rules land every legacy URL where
//   _redirects sends it. Docs: https://yandex.cloud/en/docs/storage/concepts/hosting
//   and https://yandex.cloud/en/docs/storage/concepts/limits

import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { SEO_LOCALES, getDefaultSeoLocale } from "../src/i18n/seo-config.js";
import { resolveSeoDeploymentContext } from "./deployment-profile.js";

/** A legacy path and where it now lives, in the form Cloudflare Pages applies it. */
export interface LegacyRedirect {
    /** Source path without a trailing slash, such as "/uk". */
    source: string;
    /** Slash-terminated destination path. */
    destination: string;
    /** "page" matches the source with or without a trailing slash; "tree" also moves every deeper path. */
    scope: "page" | "tree";
}

/** Redirects that share a reason. The comment heads their block in _redirects. */
export interface LegacyRedirectGroup {
    comment: readonly string[];
    redirects: LegacyRedirect[];
}

/** Bucket website routing rule in the JSON shape `yc storage bucket update --website-settings-from-file` reads. */
export interface ObjectStorageRoutingRule {
    condition: { httpErrorCodeReturnedEquals: "404"; keyPrefixEquals: string };
    redirect: {
        protocol: "PROTOCOL_HTTPS";
        hostname: string;
        httpRedirectCode: "301";
        replaceKeyPrefixWith?: string;
        replaceKeyWith?: string;
    };
}

/** Complete bucket website settings; applying them replaces the bucket's previous settings. */
export interface ObjectStorageWebsiteSettings {
    index: "index.html";
    error: "404.html";
    routingRules: ObjectStorageRoutingRule[];
}

export const OBJECT_STORAGE_WEBSITE_FILE = "_object-storage-website.json";
export const OBJECT_STORAGE_MAX_ROUTING_RULES = 50;

const CLOUDFLARE_HEADER = [
    "# Cloudflare Pages _redirects.",
    "# Generated at build time by vite-plugins/redirects.ts.",
    "# Format: source destination status",
];

/**
 * Lists every legacy page redirect the site keeps. The default locale's URL
 * segment must be non-empty; otherwise a redirect would target the root stub.
 */
export function legacyRedirectGroups(): LegacyRedirectGroup[] {
    const defaultSegment = getDefaultSeoLocale().urlSegment;
    if (!defaultSegment) {
        throw new Error("redirects: default locale has empty urlSegment - cannot build redirects");
    }
    return [
        {
            // Retired locales: kk and uk pages no longer build, but their URLs
            // sit in search indexes and bookmarks. 301 to the English
            // (x-default) variant with the deep path preserved, so
            // /uk/missing/ lands on the English page, not the homepage.
            comment: ["# Retired locales -> English (x-default) variant."],
            redirects: ["kk", "uk"].map((retired) => ({
                source: `/${retired}`,
                destination: `/${defaultSegment}/`,
                scope: "tree" as const,
            })),
        },
    ];
}

/**
 * Renders groups as Cloudflare Pages _redirects text. Trailing slashes are
 * significant in _redirects matching and no asset exists at a legacy path to
 * trigger slash normalization, so every page source is emitted both with and
 * without its trailing slash. The result ends with a newline.
 */
export function renderCloudflareRedirects(groups: readonly LegacyRedirectGroup[]): string {
    const lines = [...CLOUDFLARE_HEADER, ""];
    for (const group of groups) {
        lines.push(...group.comment);
        for (const redirect of group.redirects) {
            lines.push(`${redirect.source} ${redirect.destination} 301`);
            lines.push(
                redirect.scope === "tree"
                    ? `${redirect.source}/* ${redirect.destination}:splat 301`
                    : `${redirect.source}/ ${redirect.destination} 301`,
            );
        }
        lines.push("");
    }
    return lines.join("\n");
}

// Same page list as src/cloud/app-paths.ts, docker/nginx.conf and the bootstrap.
const APP_PAGES = [
    "dashboard",
    "library",
    "playlists",
    "plates",
    "pending",
    "map",
    "editor",
    "trips",
    "projects",
    "shares",
    "settings",
    "login",
    "local",
] as const;

/**
 * Cloudflare Pages 200-proxies. A top-level 404.html turns off the SPA
 * fallback, so these known app paths must name the locale shell themselves.
 * Unknown paths stay a 404.
 */
export function renderAppPathRewrites(): string {
    const lines = [
        "# App path routes have no file of their own. Serve the matching shell.",
        "",
    ];
    const rewrite = (source: string, destination: string): void => {
        lines.push(`${source} ${destination} 200`);
        lines.push(`${source}/ ${destination} 200`);
    };
    for (const locale of SEO_LOCALES) {
        const shell = `/${locale.urlSegment}/index.html`;
        for (const page of APP_PAGES) rewrite(`/${locale.urlSegment}/${page}`, shell);
        rewrite(`/${locale.urlSegment}/v/:id`, shell);
        rewrite(`/${locale.urlSegment}/p/:id`, shell);
        rewrite(`/${locale.urlSegment}/s/:token`, shell);
    }
    for (const page of APP_PAGES) rewrite(`/${page}`, "/index.html");
    rewrite("/v/:id", "/index.html");
    rewrite("/p/:id", "/index.html");
    rewrite("/s/:token", "/index.html");
    lines.push("");
    return lines.join("\n");
}

/**
 * Converts groups into Object Storage routing rules for the given host.
 * Every rule fires only for a missing object, so it can never shadow a
 * published page. Rules are ordered from the shortest key prefix to the
 * longest because Object Storage applies the last matching rule.
 */
export function objectStorageRoutingRules(
    groups: readonly LegacyRedirectGroup[],
    hostname: string,
): ObjectStorageRoutingRule[] {
    const rules = new Map<string, ObjectStorageRoutingRule>();
    const add = (keyPrefix: string, target: { replaceKeyPrefixWith: string } | { replaceKeyWith: string }): void => {
        const rule: ObjectStorageRoutingRule = {
            condition: { httpErrorCodeReturnedEquals: "404", keyPrefixEquals: keyPrefix },
            redirect: { protocol: "PROTOCOL_HTTPS", hostname, httpRedirectCode: "301", ...target },
        };
        const existing = rules.get(keyPrefix);
        if (existing && JSON.stringify(existing) !== JSON.stringify(rule)) {
            throw new Error(`redirects: conflicting Object Storage rules for key prefix "${keyPrefix}"`);
        }
        rules.set(keyPrefix, rule);
    };
    for (const group of groups) {
        for (const redirect of group.redirects) {
            if (redirect.scope === "tree") {
                add(objectKey(redirect.source), {
                    replaceKeyPrefixWith: objectKey(redirect.destination).replace(/\/$/, ""),
                });
            } else {
                add(objectKey(redirect.source), { replaceKeyWith: objectKey(redirect.destination) });
            }
        }
    }
    return [...rules.values()].sort(
        (left, right) => left.condition.keyPrefixEquals.length - right.condition.keyPrefixEquals.length,
    );
}

/**
 * Throws when the rules exceed the Object Storage limit or when any legacy
 * URL, with or without its trailing slash, would land somewhere other than its
 * _redirects destination. A tree redirect is also checked with a deeper path.
 * The check models Object Storage: the last matching rule wins, and a target
 * without a trailing slash reaches its directory through the bucket's own
 * slash redirect.
 */
export function assertObjectStorageRulesMatch(
    groups: readonly LegacyRedirectGroup[],
    rules: readonly ObjectStorageRoutingRule[],
): void {
    const problems: string[] = [];
    if (rules.length > OBJECT_STORAGE_MAX_ROUTING_RULES) {
        problems.push(`${rules.length} routing rules, Object Storage allows ${OBJECT_STORAGE_MAX_ROUTING_RULES}`);
    }
    for (const redirect of groups.flatMap((group) => group.redirects)) {
        const samples: Array<[path: string, expected: string]> = [
            [redirect.source, redirect.destination],
            [`${redirect.source}/`, redirect.destination],
        ];
        if (redirect.scope === "tree") {
            samples.push([`${redirect.source}/missing/`, `${redirect.destination}missing/`]);
        }
        for (const [path, expected] of samples) {
            const landing = objectStorageLanding(rules, path);
            if (landing !== expected) {
                problems.push(`${path}: Object Storage lands on ${landing ?? "404"}, _redirects sends ${expected}`);
            }
        }
    }
    if (problems.length > 0) {
        throw new Error(`redirects: Object Storage rules diverge from _redirects\n  ${problems.join("\n  ")}`);
    }
}

function objectStorageLanding(rules: readonly ObjectStorageRoutingRule[], path: string): string | null {
    const key = objectKey(path);
    let target: string | null = null;
    for (const rule of rules) {
        const prefix = rule.condition.keyPrefixEquals;
        if (!key.startsWith(prefix)) continue;
        target = rule.redirect.replaceKeyWith ?? `${rule.redirect.replaceKeyPrefixWith}${key.slice(prefix.length)}`;
    }
    if (target === null) return null;
    return target.endsWith("/") ? `/${target}` : `/${target}/`;
}

function objectKey(path: string): string {
    return path.replace(/^\//, "");
}

export function redirectsPlugin(): Plugin {
    return {
        name: "everydashcam-redirects",
        apply: "build",
        closeBundle() {
            const distDir = resolve(process.cwd(), "dist");
            // A top-level 404.html disables Pages' SPA fallback. _redirects
            // does not support 404 rewrites; a catch-all also shadows assets.
            if (!existsSync(resolve(distDir, "404.html"))) {
                throw new Error("redirects: 404.html is required to prevent soft 404 responses");
            }
            const groups = legacyRedirectGroups();
            writeFileSync(
                resolve(distDir, "_redirects"),
                `${renderCloudflareRedirects(groups)}${renderAppPathRewrites()}`,
            );

            const context = resolveSeoDeploymentContext();
            if (context.profile !== "mirror" || !context.mirror) return;
            const rules = objectStorageRoutingRules(groups, new URL(context.mirror.origin).host);
            assertObjectStorageRulesMatch(groups, rules);
            const settings: ObjectStorageWebsiteSettings = {
                index: "index.html",
                error: "404.html",
                routingRules: rules,
            };
            writeFileSync(resolve(distDir, OBJECT_STORAGE_WEBSITE_FILE), `${JSON.stringify(settings, null, 2)}\n`);
        },
    };
}
