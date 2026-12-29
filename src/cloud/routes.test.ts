import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { productSurface, requiresSession, resolveRoute } from "./routes.js";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("resolveRoute", () => {
    it("opens the gallery for the root and unknown hashes", () => {
        for (const hash of ["", "#", "#/", "#notes", "#/unknown", "#/local"]) {
            expect(resolveRoute(hash), hash).toEqual({ kind: "gallery", path: "" });
        }
    });

    it("keeps public video and playlist links in the gallery", () => {
        expect(resolveRoute(`#/v/${ID}`)).toEqual({ kind: "gallery", path: `/v/${ID}` });
        expect(resolveRoute(`#/p/${ID}`)).toEqual({ kind: "gallery", path: `/p/${ID}` });
    });

    it("opens the editor for review and library detail", () => {
        expect(resolveRoute("#/pending")).toMatchObject({ kind: "editor", surface: "pending", assets: [] });
        expect(resolveRoute(`#/library?assets=${ID}`)).toMatchObject({
            kind: "editor",
            surface: "library-detail",
            assets: [ID],
        });
        expect(resolveRoute("#/library")).toMatchObject({ kind: "cms", path: "/library" });
        expect(resolveRoute("#/library?assets=")).toMatchObject({ kind: "cms" });
        expect(resolveRoute(`#/dashboard?assets=${ID}`)).toMatchObject({ kind: "cms" });
    });

    it("maps legacy hashes onto current views", () => {
        expect(resolveRoute(`#/editor?assets=${ID}`)).toMatchObject({ kind: "editor", path: "/pending" });
        for (const hash of ["#/settings", "#/trips", "#/projects", "#/shares"]) {
            expect(resolveRoute(hash), hash).toMatchObject({ kind: "cms", path: "/dashboard" });
        }
    });

    it("requires a session only for CMS and editor views", () => {
        expect(requiresSession(resolveRoute("#/dashboard"))).toBe(true);
        expect(requiresSession(resolveRoute("#/pending"))).toBe(true);
        expect(requiresSession(resolveRoute("#/login"))).toBe(false);
        expect(requiresSession(resolveRoute("#/s/token"))).toBe(false);
        expect(requiresSession(resolveRoute(""))).toBe(false);
    });
});

describe("inline bootstrap", () => {
    const html = readFileSync("index.html", "utf8").replace(/<!--[\s\S]*?-->/g, "");
    const source = html.match(/^\s*<script id="dc-bootstrap">([\s\S]*?)<\/script>/m)?.[1];
    if (!source) throw new Error("missing bootstrap");
    const script = source.replace("__DC_LANGS__", '["de","en"]');

    function boot(hash: string, search = "") {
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
            location: { pathname: "/de/", search, hash, replace() {} },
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
        const hashes = [
            "",
            "#/",
            "#notes",
            `#/v/${ID}`,
            `#/p/${ID}`,
            "#/login",
            "#/s/token",
            "#/dashboard",
            "#/library",
            `#/library?assets=${ID}`,
            "#/playlists",
            "#/map",
            "#/pending",
            "#/local",
            "#/editor",
            "#/settings",
            "#/trips",
            "#/projects",
            "#/shares",
        ];
        for (const hash of hashes) {
            expect(boot(hash).product, hash).toBe(productSurface(resolveRoute(hash)));
        }
        expect(boot("", "?dashbase=1").product).toBe("dashbase");
    });

    it("keeps the splash until the DashBase view is ready", () => {
        const page = boot("#/dashboard");
        expect(page.classes.has("is-loading")).toBe(true);
        page.fire("dc:ready");
        expect(page.classes.has("is-loading")).toBe(true);
        page.fire("dashbase:ready");
        expect(page.classes.has("is-loading")).toBe(false);
    });
});
