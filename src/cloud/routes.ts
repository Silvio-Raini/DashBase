// Path routes of the hosted DashBase app. The inline bootstrap in index.html
// mirrors the product split so data-product is set before this module loads.

export type ProductSurface = "dashbase" | "dashbase-public";

export type DashbaseRoute =
    | { kind: "gallery"; path: string }
    | { kind: "login"; path: string; params: URLSearchParams }
    | { kind: "share"; path: string; params: URLSearchParams }
    | { kind: "cms"; path: string; params: URLSearchParams }
    | {
          kind: "editor";
          path: string;
          params: URLSearchParams;
          surface: "pending" | "library-detail" | "local";
          assets: string[];
      };

const CMS_PATHS = new Set(["/dashboard", "/library", "/playlists", "/plates", "/map"]);
const LEGACY_DASHBOARD_PATHS = new Set(["/settings", "/trips", "/projects", "/shares"]);
const PUBLIC_DETAIL = /^\/[vp]\/[0-9a-f-]{36}$/i;
const LOCALE = /^[a-z]{2}$/;

export interface AppRoute {
    path: string;
    params: URLSearchParams;
}

/** Reads a hash, a bare route, or a locale-prefixed address. */
export function parseRoute(input: string): AppRoute {
    const trimmed = input.trim();
    if (trimmed.startsWith("#") && !trimmed.startsWith("#/")) {
        return { path: "", params: new URLSearchParams() };
    }
    const hash = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
    const cut = hash.indexOf("?");
    const rawPath = (cut >= 0 ? hash.slice(0, cut) : hash).split("#")[0] ?? "";
    const query = cut >= 0 ? hash.slice(cut + 1) : "";
    return { path: routePath(rawPath), params: new URLSearchParams(query) };
}

/** Current view from the address bar, including a leftover hash route. */
export function readRoute(pathname = location.pathname, search = location.search, hash = location.hash): AppRoute {
    const legacy = parseRoute(hash);
    if (legacy.path) return { path: legacy.path, params: mergeParams(search, legacy.params) };
    const fromPath = parseRoute(`${pathname}${search}`);
    return fromPath;
}

/** Resolves a route into the view the router shows. Unknown paths open the gallery. */
export function resolveRoute(input: string, params?: URLSearchParams): DashbaseRoute {
    const parsed = parseRoute(input);
    const search = params ?? parsed.params;
    let path = parsed.path;
    if (LEGACY_DASHBOARD_PATHS.has(path)) path = "/dashboard";
    if (path === "/editor") path = "/pending";

    if (path === "/login") return { kind: "login", path, params: search };
    if (path.startsWith("/s/")) return { kind: "share", path, params: search };

    const assets = (search.get("assets") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
    if (path === "/pending") return { kind: "editor", path, params: search, surface: "pending", assets };
    if (path === "/library" && assets.length > 0) {
        return { kind: "editor", path, params: search, surface: "library-detail", assets };
    }
    // Only the browser tests' build has this route. It needs no session and no API.
    if (__LOCAL_FILES__ && path === "/local")
        return { kind: "editor", path, params: search, surface: "local", assets: [] };
    if (CMS_PATHS.has(path)) return { kind: "cms", path, params: search };
    return { kind: "gallery", path: PUBLIC_DETAIL.test(path) ? path : "" };
}

export function productSurface(route: DashbaseRoute): ProductSurface {
    return route.kind === "gallery" ? "dashbase-public" : "dashbase";
}

export function requiresSession(route: DashbaseRoute): boolean {
    if (route.kind === "cms") return true;
    return route.kind === "editor" && route.surface !== "local";
}

/** Route path without locale or trailing slash. `/de/library/` → `/library`. */
export function routePath(pathname: string): string {
    const raw = pathname.replace(/^#/, "");
    const noQuery = raw.split("?")[0] ?? "";
    const segments = noQuery.split("/").filter(Boolean);
    if (segments.length > 0 && LOCALE.test(segments[0]!)) segments.shift();
    if (segments.length === 0) return "";
    return `/${segments.join("/")}`;
}

function mergeParams(search: string, hashParams: URLSearchParams): URLSearchParams {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    for (const [key, value] of hashParams) params.set(key, value);
    return params;
}
