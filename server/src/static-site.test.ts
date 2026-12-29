import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountStaticSite } from "./static-site.js";
import type { UserRow } from "./store/types.js";

describe("mountStaticSite", () => {
    let root: string;
    const app = new Hono();
    let operator: UserRow | null = null;

    beforeAll(() => {
        root = mkdtempSync(path.join(tmpdir(), "dashbase-static-"));
        mkdirSync(path.join(root, "en"));
        mkdirSync(path.join(root, "de"));
        mkdirSync(path.join(root, "assets"));
        for (const file of ["index.html", "en/index.html", "de/index.html", "404.html"]) {
            writeFileSync(path.join(root, file), "<!doctype html><title>page</title>");
        }
        writeFileSync(path.join(root, "assets/app-abc.js"), "export {};");
        writeFileSync(path.join(root, "sw.js"), "// worker");
        writeFileSync(path.join(root, "robots.txt"), "User-agent: *");
        mountStaticSite(app, root, { findOperator: async () => operator });
    });

    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("leads every page to the app until the account exists", async () => {
        for (const url of ["/missing", "/404.html", "/en/missing"]) {
            expect((await app.request(url)).headers.get("Location"), url).toBe("/");
        }
        for (const url of ["/", "/en/", "/en/library", "/de/pending", "/assets/app-abc.js", "/robots.txt"]) {
            expect((await app.request(url)).status, url).toBe(200);
        }
        operator = { id: "operator" } as UserRow;
    });

    it.each(["/", "/en/", "/en/library", "/de/dashboard", "/en/v/0f8fad5b-d9cb-469f-a165-70867728950e", "/missing"])(
        "does not store HTML for %s",
        async (url) => {
            const response = await app.request(url);
            expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
            expect(response.headers.get("Cache-Control")).toBe("no-store");
        },
    );

    it.each([
        "/en/cameras/70mai/",
        "/en/add-my-camera/",
        "/downloads/portable/en.html",
        "/privacy",
        "/privacy.html",
        "/privacy/",
        "/en/privacy",
        "/en/privacy/",
        "/terms",
        "/terms.html",
        "/terms/",
        "/en/terms",
        "/en/terms/",
        "/de/privacy/",
        "/de/terms/",
    ])("answers 404 for the removed address %s", async (url) => {
        expect((await app.request(url)).status).toBe(404);
    });

    it("keeps hashed assets immutable", async () => {
        const response = await app.request("/assets/app-abc.js");
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    });

    it("does not store the retirement worker", async () => {
        const response = await app.request("/sw.js");
        expect(response.headers.get("Cache-Control")).toBe("no-store");
    });

    it("leaves other static files without a cache rule", async () => {
        const response = await app.request("/robots.txt");
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBeNull();
    });
});
