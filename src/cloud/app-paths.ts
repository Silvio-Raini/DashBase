// Pathnames of the hosted DashBase app. Locale stays first: /de/library.
// The inline bootstrap in index.html, the static hosts and nginx mirror this list.

const LOCALE = /^[a-z]{2}$/;
const PAGE = /^(?:dashboard|library|playlists|plates|pending|map|editor|trips|projects|shares|settings|login|local)$/;
const PUBLIC_ID = /^[0-9a-f-]{36}$/i;
const SHARE_TOKEN = /^[A-Za-z0-9_-]+$/;

/** True when a request path must receive the app shell instead of a 404. */
export function isAppDocumentPath(pathname: string): boolean {
    const cleaned = (pathname.split("?")[0] ?? pathname).replace(/\/+$/, "") || "/";
    if (cleaned === "/") return true;
    const segments = cleaned.split("/").filter(Boolean);
    if (segments.length === 1 && LOCALE.test(segments[0]!)) return true;
    const rest = localeRest(segments);
    return rest !== null && isAppRoute(rest);
}

/** File the static host should send for an app path, or null when a real file may exist. */
export function appDocumentFile(pathname: string): string | null {
    const cleaned = (pathname.split("?")[0] ?? pathname).replace(/\/+$/, "") || "/";
    if (cleaned === "/") return "/index.html";
    if (!isAppDocumentPath(cleaned)) return null;
    const segments = cleaned.split("/").filter(Boolean);
    if (segments.length === 1 && LOCALE.test(segments[0]!)) return `/${segments[0]}/index.html`;
    if (segments.length > 1 && LOCALE.test(segments[0]!)) return `/${segments[0]}/index.html`;
    // Unprefixed /library lands on the language stub, which then prefixes a locale.
    if (isAppRoute(segments.join("/"))) return "/index.html";
    return null;
}

function localeRest(segments: string[]): string | null {
    if (segments.length === 0) return "";
    if (LOCALE.test(segments[0]!)) return segments.slice(1).join("/");
    return segments.join("/");
}

function isAppRoute(rest: string): boolean {
    if (!rest) return true;
    const parts = rest.split("/");
    if (parts.length === 1 && PAGE.test(parts[0]!)) return true;
    if (parts.length === 2 && (parts[0] === "v" || parts[0] === "p") && PUBLIC_ID.test(parts[1]!)) return true;
    if (parts.length === 2 && parts[0] === "s" && SHARE_TOKEN.test(parts[1]!)) return true;
    return false;
}
