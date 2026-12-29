// Reads the built artifacts: the hosted app ships no offline cache, and
// /sw.js only retires the former service worker. Needs `npm run build` first.
// Missing dist/ skips locally but throws in CI.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DIST_DIR = resolve(__dirname, "..", "dist");
const EN_HTML = resolve(DIST_DIR, "en", "index.html");
const SW = resolve(DIST_DIR, "sw.js");

const hasDist = existsSync(EN_HTML);
if (!hasDist && process.env.CI) {
    throw new Error("no-app-cache integration: dist/en/index.html missing in CI - run `npm run build` first");
}
const itIf = hasDist ? it : it.skip;

describe("no-app-cache integration", () => {
    itIf("ships the retirement worker at /sw.js", () => {
        const worker = readFileSync(SW, "utf8");
        expect(worker).toBe(readFileSync(resolve(__dirname, "..", "public", "sw.js"), "utf8"));
        expect(worker).not.toContain('"fetch"');
        expect(worker).toContain("registration.unregister()");
    });

    itIf("builds the app shell without precache or install metadata", () => {
        const html = readFileSync(EN_HTML, "utf8");
        expect(html).not.toContain("dc-precache-revision");
        expect(html).not.toContain('rel="manifest"');
        expect(html).not.toContain('id="offline-banner"');
        expect(html).not.toContain('id="install-banner"');
        expect(existsSync(resolve(DIST_DIR, "manifest.webmanifest"))).toBe(false);
    });
});
