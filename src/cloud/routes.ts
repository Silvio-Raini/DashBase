// Hash routes of the hosted DashBase app. The inline bootstrap in index.html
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

const CMS_PATHS = new Set(["/dashboard", "/library", "/playlists", "/map"]);
const LEGACY_DASHBOARD_PATHS = new Set(["/settings", "/trips", "/projects", "/shares"]);
const PUBLIC_DETAIL = /^\/[vp]\/[0-9a-f-]{36}$/i;

export function parseHash(hash: string): { path: string; params: URLSearchParams } {
    const raw = hash.replace(/^#/, "");
    const [path, query] = raw.split("?");
    return { path: path ?? "", params: new URLSearchParams(query ?? "") };
}

/** Resolves a hash into the view the router shows. Unknown hashes open the gallery. */
export function resolveRoute(hash: string): DashbaseRoute {
    const parsed = parseHash(hash);
    const params = parsed.params;
    let path = parsed.path;
    if (LEGACY_DASHBOARD_PATHS.has(path)) path = "/dashboard";
    if (path === "/editor") path = "/pending";

    if (path === "/login") return { kind: "login", path, params };
    if (path.startsWith("/s/")) return { kind: "share", path, params };

    const assets = (params.get("assets") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
    if (path === "/pending") return { kind: "editor", path, params, surface: "pending", assets };
    if (path === "/library" && assets.length > 0) {
        return { kind: "editor", path, params, surface: "library-detail", assets };
    }
    // Only the browser tests' build has this route. It needs no session and no API.
    if (__LOCAL_FILES__ && path === "/local") return { kind: "editor", path, params, surface: "local", assets: [] };
    if (CMS_PATHS.has(path)) return { kind: "cms", path, params };
    return { kind: "gallery", path: PUBLIC_DETAIL.test(path) ? path : "" };
}

export function productSurface(route: DashbaseRoute): ProductSurface {
    return route.kind === "gallery" ? "dashbase-public" : "dashbase";
}

export function requiresSession(route: DashbaseRoute): boolean {
    if (route.kind === "cms") return true;
    return route.kind === "editor" && route.surface !== "local";
}
