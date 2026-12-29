import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("an empty overview keeps zero tiles, dashes and the library hint", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/en/dashboard");
    await waitForView(page);

    const overview = page.locator("#dashbase-platform .dashboard-page");
    await expect(overview.locator("h1")).toHaveText("Overview");
    await expect(overview.locator('[data-stat="uploaded"] .stat-value')).toHaveText("0");
    await expect(overview.locator('[data-stat="average-length"] .stat-value')).toHaveText("–");
    await expect(overview.locator('[data-stat="storage"] .stat-value')).toHaveText("0 GB");
    await expect(overview.locator('[data-stat="total-duration"] .stat-value')).toHaveText("0:00");
    await expect(overview.locator('[data-stat="distance"] .stat-value')).toHaveText("–");
    await expect(overview.locator("h2")).toHaveText("Recent recordings");
    await expect(overview.getByText("No approved recordings yet")).toBeVisible();
    await expect(overview.getByRole("link", { name: "Library" })).toBeVisible();

    await page.goto("/de/dashboard");
    await waitForView(page);
    await expect(page.locator("#dashbase-platform .dashboard-page h1")).toHaveText("Übersicht");
    await expect(page.locator('#dashbase-platform [data-stat="storage"] .stat-value')).toHaveText("0 GB");
    await expect(page.locator('#dashbase-platform [data-stat="average-length"] .stat-value')).toHaveText("–");
    await expect(page.locator("#dashbase-platform").getByText("Noch keine freigegebenen Aufnahmen")).toBeVisible();
});

test("a filled overview shows recordings, activity and linked tiles", async ({ page }) => {
    await mockApi(page, true, true);
    await page.route("**/api/me/summary", (route) =>
        route.fulfill({
            json: {
                videos: 1,
                bytes: 12.4 * 1024 ** 3,
                trips: 0,
                favorites: 0,
                recent: [
                    {
                        id: ASSET_ID,
                        filename: "clip-no-gps.mp4",
                        contentType: "video/mp4",
                        byteSize: 12.4 * 1024 ** 3,
                        status: "ready",
                        kind: "original",
                        reviewStatus: "approved",
                        hasPoster: false,
                        hasGps: true,
                        durationSec: 65,
                        recordedAt: "2026-01-01T10:00:00.000Z",
                        channel: null,
                        tripId: null,
                        error: null,
                        overlay: {},
                    },
                ],
                uploaded: 1,
                pending: 2,
                processing: 1,
                failed: 1,
                durationSec: 65,
                averageDurationSec: 65,
                distanceM: 12_400,
                withGps: 1,
                playlists: 3,
            },
        }),
    );
    await page.route("**/api/notifications", (route) =>
        route.fulfill({
            json: {
                notifications: [
                    {
                        id: "n1",
                        kind: "asset.ready",
                        payload: { filename: "clip-no-gps.mp4" },
                        createdAt: "2026-01-01T10:05:00.000Z",
                    },
                ],
            },
        }),
    );

    await page.goto("/en/dashboard");
    await waitForView(page);
    const overview = page.locator("#dashbase-platform .dashboard-page");
    await expect(overview.locator('[data-stat="uploaded"] .stat-value')).toHaveText("1");
    await expect(overview.locator('[data-stat="average-length"] .stat-value')).toHaveText("1:05");
    await expect(overview.locator('[data-stat="storage"] .stat-value')).toHaveText("12.4 GB");
    await expect(overview.locator('[data-stat="total-duration"] .stat-value')).toHaveText("1:05");
    await expect(overview.locator('[data-stat="pending"] .stat-value')).toHaveText("2");
    await expect(overview.locator('[data-stat="distance"] .stat-value')).toHaveText("12.4 km");
    await expect(overview.locator('[data-stat="playlists"] .stat-value')).toHaveText("3");
    await expect(overview.locator(".media-card")).toHaveCount(1);
    await expect(overview.locator(".activity")).toContainText("clip-no-gps.mp4");

    await overview.locator('[data-stat="approved"]').click();
    await expect(page).toHaveURL(/\/en\/library$/);
    await backToOverview(page);
    await page.locator('#dashbase-platform [data-stat="pending"]').click();
    await expect(page).toHaveURL(/\/en\/pending/);
    await expect(page.locator("#dashbase-pending-list")).toBeVisible();
    await backToOverview(page);
    await page.locator('#dashbase-platform [data-stat="with-gps"]').click();
    await expect(page).toHaveURL(/\/en\/map$/);
    await backToOverview(page);
    await page.locator('#dashbase-platform [data-stat="playlists"]').click();
    await expect(page).toHaveURL(/\/en\/playlists$/);
    await backToOverview(page);
    await page.locator('#dashbase-platform [data-stat="failed"]').click();
    await expect(page).toHaveURL(/\/en\/pending/);
});

async function backToOverview(page: Page): Promise<void> {
    await page.locator('.dashbase-topnav a[href="/en/dashboard"]').click();
    await expect(page).toHaveURL(/\/en\/dashboard$/);
    await waitForView(page);
    await expect(page.locator("#dashbase-platform .dashboard-page")).toBeVisible();
}

test("a missing recording length shows a dash on the average tile", async ({ page }) => {
    await mockApi(page, true, true);
    await page.route("**/api/me/summary", (route) =>
        route.fulfill({
            json: {
                videos: 1,
                bytes: 1024,
                trips: 0,
                favorites: 0,
                recent: [],
                uploaded: 1,
                pending: 0,
                processing: 0,
                failed: 0,
                durationSec: 0,
                averageDurationSec: null,
                distanceM: null,
                withGps: 0,
                playlists: 0,
            },
        }),
    );
    await page.goto("/de/dashboard");
    await waitForView(page);
    await expect(page.locator('#dashbase-platform [data-stat="average-length"] .stat-value')).toHaveText("–");
    await expect(page.locator('#dashbase-platform [data-stat="total-duration"] .stat-value')).toHaveText("0:00");
    await expect(page.locator('#dashbase-platform [data-stat="distance"] .stat-value')).toHaveText("–");
    await expect(page.locator('#dashbase-platform [data-stat="storage"] .stat-value')).toContainText("GB");
});

test.describe("on a narrow overview", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test("stat tiles sit in two columns and linked tiles stay tappable", async ({ page }) => {
        await mockApi(page, true, true);
        await page.goto("/en/dashboard");
        await waitForView(page);

        const tiles = page.locator("#dashbase-platform .stat-grid--primary .stat-tile");
        await expect(tiles).toHaveCount(4);
        const first = (await tiles.nth(0).boundingBox())!;
        const second = (await tiles.nth(1).boundingBox())!;
        const third = (await tiles.nth(2).boundingBox())!;
        expect(Math.abs(first.y - second.y)).toBeLessThan(2);
        expect(second.x).toBeGreaterThan(first.x + first.width - 2);
        expect(third.y).toBeGreaterThan(first.y + first.height - 2);

        const linked = page.locator("#dashbase-platform a.stat-tile--link");
        await expect(linked).toHaveCount(5);
        for (const tile of await linked.all()) {
            const box = (await tile.boundingBox())!;
            expect(box.height).toBeGreaterThanOrEqual(40);
        }
        await expect(page.locator("#dashbase-platform .media-card")).toBeVisible();
    });
});

test.describe("on a light overview", () => {
    test.use({ colorScheme: "light" });

    test("stat tiles keep dark text on the light surface", async ({ page }) => {
        await mockApi(page, true);
        await page.goto("/en/dashboard");
        await waitForView(page);
        await page.locator('.theme-toggle-btn[data-theme="light"]').click();
        await expect(page.locator("html")).toHaveClass(/dc-light/);
        const value = page.locator('#dashbase-platform [data-stat="uploaded"] .stat-value');
        await expect(value).toHaveCSS("color", "rgb(14, 14, 14)");
        const tile = page.locator('#dashbase-platform [data-stat="uploaded"]');
        await expect(tile).toHaveCSS("background-color", "rgb(234, 231, 224)");
    });
});
