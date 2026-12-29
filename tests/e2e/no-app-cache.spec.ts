import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, test } from "@playwright/test";

import { presetLocalStorage } from "./_fixtures.js";

test.use({ serviceWorkers: "allow" });

// Stands in for the former app worker: it serves a cached shell for every
// navigation and waits for open windows to close before an update takes over.
const LEGACY_WORKER = `
self.addEventListener("install", (event) => {
    event.waitUntil(caches.open("everydashcam-precache").then((cache) =>
        cache.put("/en/", new Response("<!doctype html><title>legacy</title><p id=legacy-shell>old</p>", {
            headers: { "content-type": "text/html" },
        }))));
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
    if (event.request.mode !== "navigate") return;
    event.respondWith(caches.match("/en/").then((cached) => cached || fetch(event.request)));
});
`;

let server: Server;
let origin: string;
let isLegacy = true;

test.beforeAll(async () => {
    // Worker update checks bypass Playwright routing, so a real server owns
    // the published release.
    server = createServer((request, response) => {
        const path = new URL(request.url!, "http://localhost").pathname;
        if (isLegacy) {
            if (path === "/sw.js") {
                response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
                response.end(LEGACY_WORKER);
                return;
            }
            response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
            response.end("<!doctype html><title>setup</title>");
            return;
        }
        if (path.startsWith("/api/")) {
            const body = path === "/api/public/gallery" ? { videos: [], playlists: [] } : { error: "unauthorized" };
            response.writeHead(path === "/api/public/gallery" ? 200 : 401, { "content-type": "application/json" });
            response.end(JSON.stringify(body));
            return;
        }
        const upstream = httpRequest(
            { host: "localhost", port: 4173, path: request.url, method: request.method, headers: request.headers },
            (reply) => {
                response.writeHead(reply.statusCode ?? 502, reply.headers);
                reply.pipe(response);
            },
        );
        upstream.on("error", () => response.destroy());
        request.pipe(upstream);
    });
    await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
});

test("retires an installed app worker and loads the new shell from the network", async ({ page }) => {
    isLegacy = true;
    await presetLocalStorage(page, { lang: "en" });
    await page.goto(`${origin}/en/`);
    await page.evaluate(async () => {
        await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
        await (await caches.open("everydashcam-runtime")).put("/resource", new Response("cached"));
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

    isLegacy = false;
    const cached = await page.goto(`${origin}/en/`);
    expect(cached?.fromServiceWorker(), "the old worker still serves its cached shell first").toBe(true);

    await expect(page.locator("html[data-product]:not(.is-loading)")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("#legacy-shell")).toHaveCount(0);
    await expect
        .poll(() =>
            page.evaluate(async () => ({
                registrations: (await navigator.serviceWorker.getRegistrations()).length,
                caches: await caches.keys(),
            })),
        )
        .toEqual({ registrations: 0, caches: [] });

    const fresh = await page.reload();
    expect(fresh?.fromServiceWorker()).toBe(false);
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
});

test("clears leftover caches and registrations on startup", async ({ page }) => {
    isLegacy = false;
    await presetLocalStorage(page, { lang: "en" });
    await page.goto(`${origin}/robots.txt`);
    await page.evaluate(async () => {
        await (await caches.open("everydashcam-tracker")).put("/resource", new Response("cached"));
    });
    await page.goto(`${origin}/en/`);
    await expect(page.locator("html[data-product]:not(.is-loading)")).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual([]);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});
