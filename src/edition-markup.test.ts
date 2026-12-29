import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editionMarkup } from "../vite-plugins/edition-markup.js";

const html = readFileSync("index.html", "utf8");
const LOCAL_IDS = ["folder-input", "file-input", "landing", "sidebar-cta", "drop-overlay", "upload-warning-modal"];

describe("editionMarkup", () => {
    it("removes every way to open local files from the hosted page", () => {
        const hosted = editionMarkup(html, false);
        for (const id of LOCAL_IDS) expect(hosted, id).not.toContain(`id="${id}"`);
        expect(hosted).not.toMatch(/(?:local|portable|web)-only:/);
        expect(hosted).toContain('id="trip-list"');
    });

    it("keeps them in the build for browser tests", () => {
        const local = editionMarkup(html, true);
        for (const id of LOCAL_IDS) expect(local, id).toContain(`id="${id}"`);
        expect(local).not.toMatch(/(?:local|portable|web)-only:/);
    });
});
