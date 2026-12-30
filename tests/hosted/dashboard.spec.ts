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
    await expect(overview.getByRole("heading", { name: "Recent recordings" })).toBeVisible();
    await expect(overview.getByRole("heading", { name: "From the driven route" })).toBeVisible();
    await expect(overview.getByRole("heading", { name: "From recognized plates" })).toBeVisible();
    await expect(overview.getByText("No cities or countries from the driven route yet.")).toBeVisible();
    await expect(overview.getByText("No cities or countries from recognized plates yet.")).toBeVisible();
    await expect(overview.getByText("No approved recordings yet")).toBeVisible();
    await expect(overview.getByRole("link", { name: "Library" })).toBeVisible();

    await page.goto("/de/dashboard");
    await waitForView(page);
    await expect(page.locator("#dashbase-platform .dashboard-page h1")).toHaveText("Übersicht");
    await expect(page.locator('#dashbase-platform [data-stat="storage"] .stat-value')).toHaveText("0 GB");
    await expect(page.locator('#dashbase-platform [data-stat="average-length"] .stat-value')).toHaveText("–");
    await expect(page.locator("#dashbase-platform").getByText("Noch keine freigegebenen Aufnahmen")).toBeVisible();
    await expect(
        page.locator("#dashbase-platform").getByRole("heading", { name: "Aus der gefahrenen Route" }),
    ).toBeVisible();
    await expect(
        page.locator("#dashbase-platform").getByRole("heading", { name: "Aus erkannten Kennzeichen" }),
    ).toBeVisible();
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

test("a filled overview ranks route places separately from plate places", async ({ page }) => {
    await mockApi(page, true, true);
    await page.route("**/api/me/summary", (route) =>
        route.fulfill({
            json: {
                videos: 2,
                bytes: 1024,
                trips: 0,
                favorites: 0,
                recent: [],
                uploaded: 2,
                pending: 0,
                processing: 0,
                failed: 0,
                durationSec: 20,
                averageDurationSec: 10,
                distanceM: 12_400,
                withGps: 2,
                playlists: 0,
                routePlaces: {
                    cities: [
                        { name: "Berlin", nameDe: "Berlin", country: "DE", count: 2 },
                        { name: "Munich", nameDe: "München", country: "DE", count: 1 },
                    ],
                    countries: [{ code: "DE", count: 2 }],
                },
                platePlaces: {
                    cities: [
                        { name: "Berlin", nameDe: "Berlin", country: "DE", count: 3 },
                        { name: "Wien", nameDe: "Wien", country: "AT", count: 1 },
                    ],
                    countries: [
                        { code: "DE", count: 3 },
                        { code: "AT", count: 1 },
                    ],
                },
            },
        }),
    );

    await page.goto("/en/dashboard");
    await waitForView(page);
    const overview = page.locator("#dashbase-platform .dashboard-page");
    const route = overview.locator('[data-ranking="route"]');
    const plates = overview.locator('[data-ranking="plates"]');
    await expect(route.getByRole("heading", { name: "From the driven route" })).toBeVisible();
    await expect(plates.getByRole("heading", { name: "From recognized plates" })).toBeVisible();
    await expect(route.locator('[data-places="cities"]')).toContainText("Berlin");
    await expect(route.locator('[data-places="cities"]')).toContainText("Munich");
    await expect(route.locator('[data-places="countries"]')).toContainText("Germany");
    await expect(plates.locator('[data-places="cities"]')).toContainText("Wien");
    await expect(plates.locator('[data-places="countries"]')).toContainText("Austria");
    await expect(overview.getByText("B AB 1234")).toHaveCount(0);

    await page.goto("/de/dashboard");
    await waitForView(page);
    await expect(page.locator('#dashbase-platform [data-ranking="route"] [data-places="cities"]')).toContainText(
        "München",
    );
    await expect(page.locator('#dashbase-platform [data-ranking="route"] [data-places="countries"]')).toContainText(
        "Deutschland",
    );
});

test("logged-out public pages hide the owner place rankings", async ({ page }) => {
    await mockApi(page, false);
    await page.goto("/en/");
    await waitForView(page);
    await expect(page.getByRole("heading", { name: "From the driven route" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "From recognized plates" })).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "Search plates" })).toHaveCount(0);
});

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
        const route = page.locator('#dashbase-platform [data-ranking="route"]');
        const plates = page.locator('#dashbase-platform [data-ranking="plates"]');
        await expect(route).toBeVisible();
        await expect(plates).toBeVisible();
        const routeBox = (await route.boundingBox())!;
        const platesBox = (await plates.boundingBox())!;
        expect(platesBox.y).toBeGreaterThan(routeBox.y + routeBox.height - 2);
    });

    test("German ranking rows keep every count inside the phone viewport", async ({ page }) => {
        await mockApi(page, true, true);
        await page.route("**/api/me/summary", (route) =>
            route.fulfill({
                json: {
                    videos: 3,
                    bytes: 1024,
                    trips: 0,
                    favorites: 0,
                    recent: [],
                    uploaded: 3,
                    pending: 0,
                    processing: 0,
                    failed: 0,
                    durationSec: 180,
                    averageDurationSec: 60,
                    distanceM: 84_200,
                    withGps: 3,
                    playlists: 0,
                    routePlaces: {
                        cities: [
                            { name: "Berlin", nameDe: "Berlin", country: "DE", count: 4 },
                            { name: "Munich", nameDe: "München", country: "DE", count: 2 },
                            { name: "Hamburg", nameDe: "Hamburg", country: "DE", count: 1 },
                        ],
                        countries: [
                            { code: "DE", count: 5 },
                            { code: "AT", count: 1 },
                        ],
                    },
                    platePlaces: {
                        cities: [
                            { name: "Berlin", nameDe: "Berlin", country: "DE", count: 6 },
                            { name: "Munich", nameDe: "München", country: "DE", count: 3 },
                            { name: "Vienna", nameDe: "Wien", country: "AT", count: 2 },
                        ],
                        countries: [
                            { code: "DE", count: 8 },
                            { code: "AT", count: 2 },
                        ],
                    },
                },
            }),
        );
        await page.goto("/de/dashboard");
        await waitForView(page);
        const counts = page.locator("#dashbase-platform .place-ranking-count");
        await expect(counts).toHaveCount(10);
        await expect(counts.first()).toBeVisible();

        for (let sample = 0; sample < 8; sample += 1) {
            const layout = await page.evaluate(() => {
                const width = document.documentElement.clientWidth;
                const rows = [...document.querySelectorAll("#dashbase-platform .place-ranking-count")].map((node) => {
                    const box = node.getBoundingClientRect();
                    return {
                        text: node.textContent ?? "",
                        left: box.left,
                        right: box.right,
                        width: box.width,
                    };
                });
                return { client: width, rows };
            });
            expect(layout.rows).toHaveLength(10);
            for (const row of layout.rows) {
                expect(row.text.length).toBeGreaterThan(0);
                expect(row.width).toBeGreaterThan(4);
                expect(row.left).toBeGreaterThanOrEqual(0);
                expect(row.right).toBeLessThanOrEqual(layout.client + 0.5);
            }
            await page.waitForTimeout(100);
        }
    });

    test("German phone header keeps the theme switch inside the viewport", async ({ page }) => {
        await mockApi(page, true, true);
        await page.route("**/api/me/summary", (route) =>
            route.fulfill({
                json: {
                    videos: 3,
                    bytes: 1024,
                    trips: 0,
                    favorites: 0,
                    recent: [],
                    uploaded: 3,
                    pending: 0,
                    processing: 0,
                    failed: 0,
                    durationSec: 180,
                    averageDurationSec: 60,
                    distanceM: 84_200,
                    withGps: 3,
                    playlists: 0,
                    routePlaces: {
                        cities: [
                            { name: "Berlin", nameDe: "Berlin", country: "DE", count: 4 },
                            { name: "Munich", nameDe: "München", country: "DE", count: 2 },
                            { name: "Hamburg", nameDe: "Hamburg", country: "DE", count: 1 },
                        ],
                        countries: [
                            { code: "DE", count: 5 },
                            { code: "AT", count: 1 },
                        ],
                    },
                    platePlaces: {
                        cities: [
                            { name: "Berlin", nameDe: "Berlin", country: "DE", count: 6 },
                            { name: "Munich", nameDe: "München", country: "DE", count: 3 },
                            { name: "Vienna", nameDe: "Wien", country: "AT", count: 2 },
                        ],
                        countries: [
                            { code: "DE", count: 8 },
                            { code: "AT", count: 2 },
                        ],
                    },
                },
            }),
        );
        await page.goto("/de/dashboard");
        await waitForView(page);
        const theme = page.locator("header.topbar .theme-toggle");
        await expect(theme).toBeVisible();
        await expect(page.locator("#dashbase-platform .place-ranking-count")).toHaveCount(10);

        for (let sample = 0; sample < 8; sample += 1) {
            const layout = await page.evaluate(() => {
                const width = document.documentElement.clientWidth;
                const toggle = document.querySelector("header.topbar .theme-toggle");
                const dark = document.querySelector('.theme-toggle-btn[data-theme="dark"]');
                const counts = [...document.querySelectorAll("#dashbase-platform .place-ranking-count")].map((node) => {
                    const box = node.getBoundingClientRect();
                    return { text: node.textContent ?? "", left: box.left, right: box.right, width: box.width };
                });
                const box = (node: Element | null) => {
                    if (!(node instanceof HTMLElement)) return null;
                    const rect = node.getBoundingClientRect();
                    return { left: rect.left, right: rect.right, width: rect.width };
                };
                return { width, theme: box(toggle), dark: box(dark), counts };
            });
            expect(layout.theme).not.toBeNull();
            expect(layout.dark).not.toBeNull();
            expect(layout.theme!.width).toBeGreaterThan(40);
            expect(layout.theme!.left).toBeGreaterThanOrEqual(0);
            expect(layout.theme!.right).toBeLessThanOrEqual(layout.width - 8);
            expect(layout.dark!.right).toBeLessThanOrEqual(layout.width - 8);
            expect(layout.counts).toHaveLength(10);
            for (const row of layout.counts) {
                expect(row.text.length).toBeGreaterThan(0);
                expect(row.width).toBeGreaterThan(4);
                expect(row.left).toBeGreaterThanOrEqual(0);
                expect(row.right).toBeLessThanOrEqual(layout.width + 0.5);
            }
            await page.waitForTimeout(100);
        }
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
