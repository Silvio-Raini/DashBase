// In-app addresses use the History API so a locale path such as /de/library
// stays a real URL. Hash routes still open, then rewrite to the path form.
// Same-document navigation keeps uploads alive.

import { parseLangFromPath } from "../i18n/seo-config.js";
import { isAppDocumentPath } from "./app-paths.js";
import { parseRoute, routePath } from "./routes.js";

export const NAVIGATE_EVENT = "dashbase:navigate";

/** Locale-prefixed href for a route such as `/library` or `/library?assets=`. */
export function appHref(route: string, locale = currentLocale()): string {
    const parsed = parseRoute(normalizeRoute(route));
    const path = parsed.path;
    const query = parsed.params.toString();
    const prefix = path ? `/${locale}${path}` : `/${locale}/`;
    return query ? `${prefix}?${query}` : prefix;
}

/** Absolute share or gallery address on this origin. */
export function appUrl(route: string): string {
    return `${location.origin}${appHref(route)}`;
}

export function navigate(route: string, options?: { replace?: boolean }): void {
    const href = appHref(route);
    const current = `${location.pathname}${location.search}`;
    if (href === current && !location.hash) return;
    if (options?.replace) history.replaceState(null, "", href);
    else history.pushState(null, "", href);
    window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

export function replaceRoute(route: string): void {
    const href = appHref(route);
    if (`${location.pathname}${location.search}` === href && !location.hash) return;
    history.replaceState(null, "", href);
}

/** Turns `/de/#/library?assets=` and unprefixed `/library` into `/de/library`. */
export function canonicalizeAddress(): boolean {
    const locale = currentLocale();
    const legacy = parseRoute(location.hash);
    if (legacy.path || location.hash === "#/" || location.hash === "#") {
        const params = new URLSearchParams(location.search);
        for (const [key, value] of legacy.params) params.set(key, value);
        const next = withQuery(appHref(legacy.path || "/", locale), params.toString());
        if (`${location.pathname}${location.search}${location.hash}` !== next) {
            history.replaceState(null, "", next);
            return true;
        }
        return false;
    }
    const path = routePath(location.pathname);
    const hasLocale = parseLangFromPath(location.pathname) !== null;
    if (!hasLocale && path) {
        const next = withQuery(appHref(path, locale), location.search.replace(/^\?/, ""));
        if (`${location.pathname}${location.search}` !== next) {
            history.replaceState(null, "", next);
            return true;
        }
    }
    if (location.pathname.length > 1 && location.pathname.endsWith("/") && path) {
        const next = withQuery(appHref(path, locale), location.search.replace(/^\?/, ""));
        history.replaceState(null, "", next);
        return true;
    }
    return false;
}

/** Starts History navigation and in-app link handling. */
export function installNavigation(onChange: () => void): void {
    canonicalizeAddress();
    window.addEventListener("popstate", onChange);
    window.addEventListener(NAVIGATE_EVENT, onChange);
    window.addEventListener("hashchange", () => {
        canonicalizeAddress();
        onChange();
    });
    document.addEventListener("click", onDocumentClick);
}

function onDocumentClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest("a");
    if (!(link instanceof HTMLAnchorElement)) return;
    if (link.target && link.target !== "_self") return;
    if (link.hasAttribute("download")) return;
    const href = link.getAttribute("href");
    if (!href || href.startsWith("mailto:") || href.startsWith("javascript:")) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname.startsWith("/api/")) return;
    const hashRoute = parseRoute(url.hash);
    if (hashRoute.path || url.hash === "#/" || url.hash === "#") {
        event.preventDefault();
        const params = new URLSearchParams(url.search);
        for (const [key, value] of hashRoute.params) params.set(key, value);
        const query = params.toString();
        navigate(query ? `${hashRoute.path || "/"}?${query}` : hashRoute.path || "/");
        return;
    }
    if (!isAppDocumentPath(url.pathname)) return;
    const locale = parseLangFromPath(url.pathname);
    if (locale && locale !== currentLocale()) return;
    event.preventDefault();
    navigate(`${routePath(url.pathname) || "/"}${url.search}`);
}

function currentLocale(): string {
    return parseLangFromPath(location.pathname) ?? (document.documentElement.lang || "en");
}

function normalizeRoute(route: string): string {
    if (route.startsWith("#") || route.startsWith("/")) return route;
    return `/${route}`;
}

function withQuery(href: string, query: string): string {
    const clean = query.replace(/^\?/, "");
    if (!clean) return href.split("?")[0] ?? href;
    const base = href.split("?")[0] ?? href;
    return `${base}?${clean}`;
}
