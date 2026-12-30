import type { Page } from "@playwright/test";

import { DESKTOP, expect, MOBILE, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

const GPS = [
    { lat: 52.0, lon: 13.0, t: 0 },
    { lat: 52.1, lon: 13.1, t: 1.5 },
    { lat: 52.2, lon: 13.2, t: 3 },
];

const CUT = {
    durationSec: 3,
    overlay: { trimStartSec: 1, trimEndSec: 2 },
    gpsPoints: GPS,
};

async function openApprovedLibraryClip(page: Page): Promise<void> {
    await mockApi(page, true, true, CLIP, CUT);
    await page.goto("/en/library");
    await waitForView(page);
    await page.locator("#dashbase-platform .media-thumb").click();
    await expect(page.locator("#player-total")).toHaveText("0:01");
    await expect(page.locator("#player-export")).toBeEnabled();
}

test("approve hides the download Original/Custom switch", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { durationSec: 3, reviewStatus: "pending", gpsPoints: GPS });
    await page.goto(`/en/pending?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect(page.locator("#player-export")).toBeEnabled();
    await expect(page.locator("#player-export")).toHaveAccessibleName("Approve");
    await expect(page.locator("#player-download")).toBeHidden();
    await page.locator("#player-export").click();
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#export-panel-title")).toHaveText("Approve");
    await expect(page.locator("#export-panel-approve-form textarea")).toBeVisible();
    await expect(page.locator("#export-trim-bar")).toBeVisible();
    await expect(page.locator("#export-panel-save-btn")).toHaveText("Approve");
    await expect(page.locator("#export-panel-download-mode")).toHaveCSS("display", "none");
    await expect(page.locator('#export-panel-download-mode button[data-mode="custom"]')).toBeHidden();
    await expect(page.locator(".export-panel__video-only")).toBeHidden();
});

test("an approved library clip re-cuts without the download switch", async ({ page }) => {
    await openApprovedLibraryClip(page);
    await expect(page.locator("#player-export")).toHaveAccessibleName("Re-cut");
    await expect(page.locator("#player-download")).toBeVisible();
    await expect(page.locator("#player-download")).toHaveAccessibleName("Download clip");
    const downloadBox = await page.locator("#player-download").boundingBox();
    const exportBox = await page.locator("#player-export").boundingBox();
    expect(downloadBox?.width ?? 0).toBeLessThan(exportBox?.width ?? 0);

    await page.locator("#player-export").click();
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#export-panel-title")).toHaveText("Re-cut");
    await expect(page.locator("#export-trim-bar")).toBeVisible();
    await expect(page.locator("#export-panel-save-btn")).toHaveText("Save");
    await expect(page.locator("#export-panel-download-mode")).toBeHidden();
    await expect(page.locator('#export-panel-download-mode button[data-mode="custom"]')).toBeHidden();
    await expect(page.locator(".export-panel__video-only")).toBeHidden();
    await expect(page.locator("#player-total")).toHaveText("0:03");
});

test("download is a small secondary action and only then shows Custom", async ({ page }) => {
    await openApprovedLibraryClip(page);
    await page.locator("#player-download").click();
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#export-panel-title")).toHaveText("Download clip");
    await expect(page.locator("#export-panel-download-mode")).toHaveCSS("display", "flex");
    await expect(page.locator("#export-panel-original-note")).toBeVisible();
    await expect(page.locator(".export-panel__video-only")).toBeHidden();
    await expect(page.locator("#export-panel-save-btn")).toHaveText("Download clip");

    await page.locator('#export-panel-download-mode button[data-mode="custom"]').click();
    await expect(page.locator("#export-panel-original-note")).toBeHidden();
    await expect(page.locator(".export-panel__video-only")).toBeVisible();
    await expect(page.locator("#export-panel-output")).toBeVisible();
    await expect(page.locator("#export-panel")).toContainText("Quality");
});

test("a library download link opens the Original/Custom switch", async ({ page }) => {
    await mockApi(page, true, true, CLIP, CUT);
    await page.goto(`/en/library?assets=${ASSET_ID}&download=1`);
    await waitForView(page);
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#export-panel-title")).toHaveText("Download clip");
    await expect(page.locator("#export-panel-download-mode")).toBeVisible();
    await expect(page.locator("#player-export")).toHaveAccessibleName("Re-cut");
});

for (const [label, viewport] of [
    ["desktop", DESKTOP],
    ["phone", MOBILE],
] as const) {
    test(`the download panel stays clickable after leaving settings by history on ${label}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await mockApi(page, true, true, CLIP, CUT);
        await page.goto(`/en/library?assets=${ASSET_ID}&download=1&mode=custom`);
        await waitForView(page);
        await expect(page.locator("#export-panel")).toBeVisible();

        await page.evaluate(() => {
            history.pushState(null, "", "/en/library");
            dispatchEvent(new Event("dashbase:navigate"));
        });
        await expect(page.locator("#dashbase-platform .media-thumb")).toBeVisible();
        await expect(page.locator("main.layout")).toHaveAttribute("inert", "");
        await page.locator("#settings-btn").click();
        await expect(page.locator("#settings-modal")).toBeVisible();

        await page.goBack();
        await expect(page.locator("#export-panel")).toBeVisible();
        await expect(page.locator("#trip-preparation")).toBeHidden();
        await page.locator("#settings-modal-header-close").click();
        await expect(page.locator("#settings-modal")).toBeHidden();
        await expect(page.locator("main.layout")).not.toHaveAttribute("inert");

        const faster = page.locator("#export-panel").getByRole("button", { name: "2x", exact: true });
        await faster.click();
        await expect(faster).toHaveAttribute("aria-pressed", "true");
        await page.locator("#export-panel-close").click();
        await expect(page.locator("#export-panel")).toBeHidden();
    });
}
