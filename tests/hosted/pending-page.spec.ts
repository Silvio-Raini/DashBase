import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

const FAIL_ID = "1f8fad5b-d9cb-469f-a165-70867728950f";
const UPLOAD_ID = "2f8fad5b-d9cb-469f-a165-70867728950a";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("empty pending shows the review card on desktop", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/de/#/pending");
    await waitForView(page);
    await expect(page.locator("#dashbase-pending-list h2")).toHaveText("Ausstehend");
    await expect(page.locator(".dashbase-pending-empty-title")).toHaveText("Nichts wartet auf Freigabe");
    await expect(page.locator(".dashbase-pending-empty .dc-btn")).toHaveAttribute("href", "#/library");
    await expect(page.locator(".empty-state-title")).toHaveText("Nichts wartet auf Freigabe");
    await page.locator(".dashbase-pending-empty .dc-btn").click();
    await expect(page.locator("#dashbase-platform .library-page")).toBeVisible();
});

test("empty pending fills a narrow viewport without the trips toggle", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, true);
    await page.goto("/en/#/pending");
    await waitForView(page);
    await expect(page.locator("#topbar-burger")).toBeHidden();
    await expect(page.locator(".dashbase-pending-empty-title")).toHaveText("Nothing waiting for review");
    await expect(page.locator(".dashbase-pending-empty")).toBeVisible();
    const sidebar = await page.locator("#sidebar").boundingBox();
    expect(sidebar!.width).toBeGreaterThan(360);
    await page.locator(".dashbase-pending-empty .dc-btn").click();
    await expect(page.locator("#dashbase-platform .library-page")).toBeVisible();
});

test("pending lists only ready or failed originals waiting for review", async ({ page }) => {
    await mockApi(page, true, true, undefined, { reviewStatus: "pending" });
    await page.route("**/api/assets?*", async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.get("surface") !== "pending") return route.fallback();
        return route.fulfill({
            json: {
                assets: [
                    {
                        id: ASSET_ID,
                        filename: "ready.mp4",
                        status: "ready",
                        kind: "original",
                        reviewStatus: "pending",
                        byteSize: 1000,
                        hasPoster: false,
                        durationSec: 10,
                    },
                    {
                        id: FAIL_ID,
                        filename: "failed.mp4",
                        status: "failed",
                        kind: "original",
                        reviewStatus: "pending",
                        byteSize: 1000,
                        hasPoster: false,
                        durationSec: null,
                        error: "timeout",
                    },
                    {
                        id: UPLOAD_ID,
                        filename: "upload.mp4",
                        status: "processing",
                        kind: "original",
                        reviewStatus: "pending",
                        byteSize: 1000,
                        hasPoster: false,
                        durationSec: null,
                    },
                ],
            },
        });
    });
    await page.goto("/de/#/pending");
    await waitForView(page);
    await expect(page.locator(".dashbase-pending-row")).toHaveCount(2);
    await expect(page.locator(".dashbase-pending-row")).toContainText(["ready.mp4", "failed.mp4"]);
    await expect(page.locator("#dashbase-pending-list")).not.toContainText("upload.mp4");
});

test("a ready pending clip keeps the mobile trips toggle", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, true, true, undefined, { reviewStatus: "pending" });
    await page.goto("/de/#/pending");
    await waitForView(page);
    await expect(page.locator("#dashbase-pending-list .dashbase-pending-row")).toBeAttached();
    await expect(page.locator("#topbar-burger")).toBeVisible();
});
