import type { Page } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

const PLAYLIST = {
    id: "alps",
    name: "Alps",
    visibility: "private" as const,
    createdAt: "2026-01-01T10:00:00.000Z",
};

async function openPendingApprove(page: Page, locale: "en" | "de"): Promise<void> {
    await mockApi(page, true, true, CLIP, { durationSec: 3, reviewStatus: "pending" });
    await page.route("**/api/collections", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({ json: { collections: [PLAYLIST] } });
    });
    await page.goto(`/${locale}/#/pending?assets=${ASSET_ID}`);
    await waitForView(page);
    const dismissLang = page.locator(".lang-banner-dismiss");
    if (await dismissLang.isVisible()) await dismissLang.click();
    await expect(page.locator("#player-export")).toBeEnabled();
    await page.locator("#player-export").click();
    await expect(page.locator("#export-panel")).toBeVisible();
}

test("approve panel labels the share fields and keeps the header close", async ({ page }) => {
    await openPendingApprove(page, "en");
    await expect(page.locator("#export-panel")).toHaveAttribute("data-purpose", "approve");
    await expect(page.locator("#export-panel-title")).toHaveText("Approve");
    await expect(page.getByLabel("Description")).toBeVisible();
    await expect(page.getByLabel("Keywords")).toBeVisible();
    await expect(page.getByRole("group", { name: "Playlists" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Alps" })).toBeVisible();
    await expect(page.locator("#export-panel-cancel-btn")).toBeHidden();
    await expect(page.locator("#export-panel-back-to-trim")).toHaveText("Back to trim");
    await expect(page.locator("#export-panel-save-btn")).toHaveText("Approve");
    await page.locator("#export-panel-close").click();
    await expect(page.locator("#export-panel")).toBeHidden();
});

test("German approve panel keeps the same field meaning", async ({ page }) => {
    await presetLocalStorage(page, { lang: "de" });
    await page.setViewportSize({ width: 390, height: 844 });
    await openPendingApprove(page, "de");
    await expect(page.locator("#export-panel-title")).toHaveText("Freischalten");
    await expect(page.getByLabel("Beschreibung")).toBeVisible();
    await expect(page.getByLabel("Schlagwörter")).toBeVisible();
    await expect(page.getByRole("group", { name: "Playlists" })).toBeVisible();
    await expect(page.locator("#export-panel-save-btn")).toHaveText("Freischalten");
    await expect(page.locator("#export-panel-back-to-trim")).toHaveText("Zum Zuschnitt");
});

test("approve still requires a description and posts the share fields", async ({ page }) => {
    let posted: { description?: string; keywords?: string[]; playlistIds?: string[] } | null = null;
    await openPendingApprove(page, "en");
    await page.route(`**/api/assets/${ASSET_ID}/approve`, async (route) => {
        posted = route.request().postDataJSON() as {
            description?: string;
            keywords?: string[];
            playlistIds?: string[];
        };
        return route.fulfill({ json: { ok: true } });
    });

    await page.locator("#export-panel-save-btn").click();
    await expect(
        page.locator("#toast-container").getByText("Add a description first, then approve the clip."),
    ).toBeVisible();
    expect(posted).toBeNull();

    await page.getByLabel("Description").fill("Fog in the valley, clear view from the pass.");
    await page.getByLabel("Keywords").fill("alps, morning");
    await page.getByRole("checkbox", { name: "Alps" }).check();
    await page.locator("#export-panel-save-btn").click();
    await expect.poll(() => posted).not.toBeNull();
    expect(posted).toMatchObject({
        description: "Fog in the valley, clear view from the pass.",
        keywords: ["alps", "morning"],
        playlistIds: ["alps"],
    });
});
