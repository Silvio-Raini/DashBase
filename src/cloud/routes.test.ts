import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { isAppDocumentPath } from "./app-paths.js";
import { productSurface, requiresSession, resolveRoute } from "./routes.js";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("resolveRoute", () => {
    it("opens the gallery for the root and unknown paths", () => {
        for (const path of ["", "/", "/unknown", "/local"]) {
            expect(resolveRoute(path), path).toEqual({ kind: "gallery", path: "" });
        }
        for (const hash of ["", "#", "#/", "#notes", "#/unknown", "#/local"]) {
            expect(resolveRoute(hash), hash).toEqual({ kind: "gallery", path: "" });
        }
    });

    it("keeps public video and playlist links in the gallery", () => {
        expect(resolveRoute(`/v/${ID}`)).toEqual({ kind: "gallery", path: `/v/${ID}` });
        expect(resolveRoute(`/de/p/${ID}`)).toEqual({ kind: "gallery", path: `/p/${ID}` });
        expect(resolveRoute(`#/v/${ID}`)).toEqual({ kind: "gallery", path: `/v/${ID}` });
        expect(resolveRoute(`#/p/${ID}`)).toEqual({ kind: "gallery", path: `/p/${ID}` });
    });

    it("opens the editor for review and library detail", () => {
        expect(resolveRoute("/pending")).toMatchObject({ kind: "editor", surface: "pending", assets: [] });
        expect(resolveRoute(`/library?assets=${ID}`)).toMatchObject({
            kind: "editor",
            surface: "library-detail",
            assets: [ID],
        });
        expect(resolveRoute("/de/library")).toMatchObject({ kind: "cms", path: "/library" });
        expect(resolveRoute("/de/plates")).toMatchObject({ kind: "cms", path: "/plates" });
        expect(resolveRoute("/library?assets=")).toMatchObject({ kind: "cms" });
        expect(resolveRoute("#notes")).toEqual({ kind: "gallery", path: "" });
        expect(resolveRoute(`/dashboard?assets=${ID}`)).toMatchObject({ kind: "cms" });
    });

    it("maps legacy paths onto current views", () => {
        expect(resolveRoute(`/editor?assets=${ID}`)).toMatchObject({ kind: "editor", path: "/pending" });
        for (const path of ["/settings", "/trips", "/projects", "/shares"]) {
            expect(resolveRoute(path), path).toMatchObject({ kind: "cms", path: "/dashboard" });
        }
    });

    it("requires a session only for CMS and editor views", () => {
        expect(requiresSession(resolveRoute("/dashboard"))).toBe(true);
        expect(requiresSession(resolveRoute("/pending"))).toBe(true);
        expect(requiresSession(resolveRoute("/login"))).toBe(false);
        expect(requiresSession(resolveRoute("/s/token"))).toBe(false);
        expect(requiresSession(resolveRoute(""))).toBe(false);
    });
});

describe("app document paths", () => {
    it("serves the shell for locale app routes and still 404s unknown pages", () => {
        expect(isAppDocumentPath("/de/library")).toBe(true);
        expect(isAppDocumentPath("/de/plates")).toBe(true);
        expect(isAppDocumentPath("/de/dashboard")).toBe(true);
        expect(isAppDocumentPath("/de/pending")).toBe(true);
        expect(isAppDocumentPath(`/de/v/${ID}`)).toBe(true);
        expect(isAppDocumentPath("/en/s/token")).toBe(true);
        expect(isAppDocumentPath("/de/")).toBe(true);
        expect(isAppDocumentPath("/de/privacy")).toBe(false);
        expect(isAppDocumentPath("/en/cameras/70mai/")).toBe(false);
    });
});

describe("inline bootstrap", () => {
    const html = readFileSync("index.html", "utf8").replace(/<!--[\s\S]*?-->/g, "");
    const source = html.match(/^\s*<script id="dc-bootstrap">([\s\S]*?)<\/script>/m)?.[1];
    if (!source) throw new Error("missing bootstrap");
    const script = source.replace("__DC_LANGS__", '["de","en"]');

    function boot(pathname: string, hash = "", search = "") {
        const attributes = new Map<string, string>();
        const classes = new Set<string>();
        const listeners = new Map<string, (() => void)[]>();
        runInNewContext(script, {
            document: {
                documentElement: {
                    lang: "en",
                    classList: {
                        add: (name: string) => classes.add(name),
                        remove: (name: string) => classes.delete(name),
                    },
                    hasAttribute: (name: string) => name === "data-prerendered" || attributes.has(name),
                    setAttribute: (name: string, value: string) => attributes.set(name, value),
                },
                getElementById: () => null,
            },
            location: { pathname, search, hash, replace() {} },
            localStorage: { getItem: () => null },
            navigator: { language: "de-DE" },
            window: {},
            addEventListener: (type: string, listener: () => void) => {
                listeners.set(type, [...(listeners.get(type) ?? []), listener]);
            },
            removeEventListener() {},
            setTimeout() {},
        });
        const fire = (type: string) => {
            for (const listener of listeners.get(type) ?? []) listener();
        };
        return { product: attributes.get("data-product"), classes, fire };
    }

    it("sets the same data-product as the router", () => {
        const paths = [
            "/de/",
            "/de/unknown",
            `/de/v/${ID}`,
            `/de/p/${ID}`,
            "/de/login",
            "/de/s/token",
            "/de/dashboard",
            "/de/library",
            `/de/library?assets=${ID}`,
            "/de/playlists",
            "/de/plates",
            "/de/map",
            "/de/pending",
            "/de/local",
            "/de/editor",
            "/de/settings",
            "/de/trips",
            "/de/projects",
            "/de/shares",
        ];
        for (const address of paths) {
            const cut = address.indexOf("?");
            const pathname = cut >= 0 ? address.slice(0, cut) : address;
            const search = cut >= 0 ? address.slice(cut) : "";
            const route = `${pathname.replace(/^\/de/, "")}${search}` || "/";
            expect(boot(pathname, "", search).product, address).toBe(productSurface(resolveRoute(route)));
        }
        expect(boot("/de/", "#/library").product).toBe("dashbase");
        expect(boot("/de/", "", "?dashbase=1").product).toBe("dashbase");
    });

    it("keeps the splash until the DashBase view is ready", () => {
        const page = boot("/de/dashboard");
        expect(page.classes.has("is-loading")).toBe(true);
        page.fire("dc:ready");
        expect(page.classes.has("is-loading")).toBe(true);
        page.fire("dashbase:ready");
        expect(page.classes.has("is-loading")).toBe(false);
    });
});
