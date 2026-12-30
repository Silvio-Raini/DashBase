import { statSync } from "node:fs";
import path from "node:path";
import type { Page, Route } from "@playwright/test";

import {
    canEncodeHighProfileH264,
    DESKTOP,
    expect,
    installExportCapture,
    presetLocalStorage,
    readExportResult,
    test,
} from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback } from "./_api.js";

const LARGE = path.join(CLIP, "../../detector-motion/small-plate-crisp-slow-motion.mp4");
const SMALL = path.join(CLIP, "../../following-distance/vehicle-ahead.mp4");
const CONTENT = `**/api/assets/${ASSET_ID}/content**`;
const CUT = { trimStartSec: 1, trimEndSec: 3 };

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
    await installExportCapture(page);
    await page.setViewportSize(DESKTOP);
});

/** The player always asks for ranges; only the export loads a whole file. */
function isWholeFile(route: Route): boolean {
    return !route.request().headers().range;
}

async function openCustomExport(page: Page): Promise<void> {
    await page.goto(`/en/library?assets=${ASSET_ID}&download=1&mode=custom`);
    await waitForCloudPlayback(page);
    await expect(page.locator("#export-panel-output")).toBeVisible();
}

async function save(page: Page): Promise<void> {
    await page.locator("#export-panel-save-btn").click();
    await expect(page.locator("#export-panel-done-summary")).toBeVisible({ timeout: 90_000 });
}

function exportSettings(page: Page) {
    return page.evaluate(
        () =>
            window.__everydashcam
                .dumpLog()
                .reverse()
                .find((record) => record.msg === "export settings")?.ctx,
    );
}

function leftoverSources(page: Page): Promise<number> {
    return page.evaluate(async () => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("dashbase-export-sources");
        let count = 0;
        for await (const _name of root.keys()) count += 1;
        return count;
    });
}

test("custom export copies a streamed recording and cleans up after itself", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { durationSec: 3, overlay: { trimStartSec: 1, trimEndSec: 2 } });
    let downloads = 0;
    await page.route(CONTENT, (route) => {
        if (isWholeFile(route)) downloads += 1;
        return fulfillVideo(route, CLIP);
    });
    await openCustomExport(page);
    expect(downloads, "opening the panel downloads nothing").toBe(0);
    await save(page);
    expect(downloads).toBe(1);
    expect(await exportSettings(page)).toMatchObject({ mode: "stream-copy", frameRate: 30 });
    expect((await readExportResult(page))?.mdat).toBe(true);
    await expect.poll(() => leftoverSources(page)).toBe(0);
});

test("custom export reads the original behind a lighter playback copy", async ({ page }) => {
    test.setTimeout(120_000);
    await mockApi(page, true, true, LARGE, { durationSec: 6, overlay: CUT });
    await page.route(`**/api/assets/${ASSET_ID}`, (route) =>
        route.fulfill({
            json: {
                asset: {
                    id: ASSET_ID,
                    filename: "clip-no-gps.mp4",
                    contentType: "video/mp4",
                    byteSize: statSync(LARGE).size,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "approved",
                    hasPoster: false,
                    hasGps: false,
                    hasPlayback: true,
                    durationSec: 6,
                    recordedAt: "2026-01-01T10:00:00.000Z",
                    channel: null,
                    overlay: CUT,
                },
            },
        }),
    );
    const downloads: string[] = [];
    await page.route(CONTENT, (route) => {
        const isCopy = new URL(route.request().url()).searchParams.has("playback");
        if (isWholeFile(route)) downloads.push(isCopy ? "copy" : "original");
        return fulfillVideo(route, isCopy ? SMALL : LARGE);
    });
    await openCustomExport(page);
    test.skip(!(await canEncodeHighProfileH264(page)), "WebCodecs High-profile H.264 encode not available");
    await page.locator("#export-panel").getByRole("button", { name: "2x", exact: true }).click();
    await expect(page.locator("#export-panel-action-estimate")).toContainText("1920×1080");
    await save(page);
    expect(downloads).toEqual(["original"]);
    expect(await exportSettings(page)).toMatchObject({ mode: "single", width: 1920, height: 1080 });
});

test.describe("when the recording cannot be loaded", () => {
    test.use({ tolerateConsole: [/Failed to load resource|^\[export-flow\] export failed/] });

    test("the export says so and can be cancelled while loading", async ({ page }) => {
        await mockApi(page, true, true, CLIP, { durationSec: 3 });
        let held: Route | null = null;
        let isHeld = true;
        await page.route(CONTENT, (route) => {
            if (!isWholeFile(route)) return fulfillVideo(route, CLIP);
            if (isHeld) {
                held = route;
                return;
            }
            return route.fulfill({ status: 503, body: "" });
        });
        await openCustomExport(page);
        await page.locator("#export-panel-save-btn").click();
        await expect(page.locator("#export-panel")).toContainText("Loading recordings from the library");
        await page.locator("#export-panel").getByRole("button", { name: "Cancel" }).click();
        await expect(page.locator("#export-panel-save-btn")).toBeEnabled();
        await expect.poll(() => leftoverSources(page)).toBe(0);
        await (held as Route | null)?.abort().catch(() => {});

        isHeld = false;
        await page.locator("#export-panel-save-btn").click();
        await expect(page.locator(".export-panel__error-status")).toContainText(
            "Couldn't load the recordings from the library",
        );
    });
});
