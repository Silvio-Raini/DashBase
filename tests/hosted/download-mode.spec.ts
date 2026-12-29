import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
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

test("approve hides the download Original/Custom switch", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { durationSec: 3, reviewStatus: "pending", gpsPoints: GPS });
    await page.goto(`/en/#/pending?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect(page.locator("#player-export")).toBeEnabled();
    await page.locator("#player-export").click();
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#export-panel-approve-form textarea")).toBeVisible();
    await expect(page.locator("#export-panel-download-mode")).toHaveCSS("display", "none");
    await expect(page.locator('#export-panel-download-mode button[data-mode="custom"]')).toBeHidden();
    await expect(page.locator(".export-panel__video-only")).toBeHidden();
});

test("custom download shows the local export options", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        overlay: { trimStartSec: 1, trimEndSec: 2 },
        gpsPoints: GPS,
    });
    await page.goto("/en/#/library");
    await waitForView(page);
    await page.locator("#dashbase-platform .media-thumb").click();
    await expect(page.locator("#player-export")).toBeEnabled();
    await page.locator("#player-export").click();
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#export-panel-download-mode")).toHaveCSS("display", "flex");
    await expect(page.locator("#export-panel-original-note")).toBeVisible();
    await expect(page.locator(".export-panel__video-only")).toBeHidden();

    await page.locator('#export-panel-download-mode button[data-mode="custom"]').click();
    await expect(page.locator("#export-panel-original-note")).toBeHidden();
    await expect(page.locator(".export-panel__video-only")).toBeVisible();
    await expect(page.locator("#export-panel-output")).toBeVisible();
    await expect(page.locator("#export-panel")).toContainText("Quality");
});
