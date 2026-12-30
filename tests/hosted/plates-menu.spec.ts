import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

const BERLIN_KEY = "berlin-plate";
const MUNICH_KEY = "munich-plate";

const BERLIN = {
    key: BERLIN_KEY,
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.91,
    assetCount: 1,
    readingCount: 1,
};

const MUNICH = {
    key: MUNICH_KEY,
    number: "M XY 987",
    country: "DE",
    city: "München",
    confidence: 0.88,
    assetCount: 1,
    readingCount: 1,
};

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function expectReadableNavLabels(page: Page): Promise<void> {
    const nav = page.locator(".dashbase-topnav");
    await expect(nav).toBeVisible();
    const navBox = await nav.boundingBox();
    expect(navBox).not.toBeNull();
    let visibleCount = 0;
    for (const link of await nav.locator("a").all()) {
        const box = await link.boundingBox();
        if (!box || !navBox) continue;
        const visible = Math.max(0, Math.min(box.x + box.width, navBox.x + navBox.width) - Math.max(box.x, navBox.x));
        const label = (await link.textContent())?.trim() ?? "";
        expect(label.length).toBeGreaterThan(1);
        if (visible <= 1) continue;
        visibleCount += 1;
        const whole = visible + 1 >= box.width;
        expect(whole || visible > 32, label).toBe(true);
    }
    expect(visibleCount).toBeGreaterThan(1);
}

async function mockPlates(
    page: Page,
    plates: Array<typeof BERLIN & { regionName?: string; parentRegion?: string }> = [BERLIN, MUNICH],
): Promise<void> {
    await mockApi(page, true, true);
    await page.route("**/api/plates", (route) => route.fulfill({ json: { plates } }));
    await page.route("**/api/plates/*/assets", (route) => {
        const key = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3] ?? "");
        if (key !== BERLIN_KEY && key !== MUNICH_KEY)
            return route.fulfill({ status: 404, json: { error: "not_found" } });
        return route.fulfill({
            json: {
                plate: key === BERLIN_KEY ? BERLIN : MUNICH,
                assets: [
                    {
                        id: ASSET_ID,
                        filename: "clip-no-gps.mp4",
                        contentType: "video/mp4",
                        byteSize: 1024,
                        status: "ready",
                        kind: "original",
                        reviewStatus: "approved",
                        hasPoster: false,
                        hasGps: false,
                        durationSec: 10,
                        recordedAt: "2026-01-01T10:00:00.000Z",
                        channel: null,
                        tripId: null,
                        error: null,
                        overlay: {},
                    },
                ],
            },
        });
    });
}

test("the signed-in menu opens plates and a plate opens its videos", async ({ page }) => {
    await mockPlates(page);
    await page.goto("/en/dashboard");
    await waitForView(page);
    await page.getByRole("link", { name: "Plates" }).click();
    await waitForView(page);
    const view = page.locator("#dashbase-platform .plates-page");
    await expect(view.getByRole("heading", { level: 1 })).toHaveText("Plates");
    await expect(page).toHaveURL(/\/en\/plates\?key=berlin-plate$/);
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toBeVisible();
    await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toBeVisible();
    await expect(view.locator(".plate-badge").first()).toContainText("B AB 1234");
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" }).getByText("Berlin")).toBeVisible();
    await expect(view.locator(".playlist-row")).toHaveCount(1);
    await view.getByRole("link", { name: "M XY 987, Germany, München" }).click();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("M XY 987");
});

test("plate search finds a number, a country and a city alone", async ({ page }) => {
    await mockPlates(page);
    await page.goto("/en/plates");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .plates-page");
    const search = view.getByRole("searchbox", { name: "Search plates" });
    await search.fill("Berlin");
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toBeVisible();
    await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toHaveCount(0);
    await search.fill("München");
    await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toBeVisible();
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toHaveCount(0);
    await search.fill("Germany");
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toBeVisible();
    await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toBeVisible();
    await search.fill("BAB1234");
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toBeVisible();
    await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toHaveCount(0);
});

test("plate search finds a region and a parent region", async ({ page }) => {
    await mockPlates(page, [BERLIN, { ...MUNICH, regionName: "City of Munich", parentRegion: "Bavaria" }]);
    await page.goto("/en/plates");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .plates-page");
    const search = view.getByRole("searchbox", { name: "Search plates" });
    for (const query of ["Bavaria", "City of Munich"]) {
        await search.fill(query);
        await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toBeVisible();
        await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toHaveCount(0);
    }
});

test("two plates from the same video stay separate entries", async ({ page }) => {
    await mockPlates(page);
    await page.goto("/en/plates");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .plates-page");
    await expect(view.locator(".plate-nav-link")).toHaveCount(2);
    await expect(view.getByRole("link", { name: "B AB 1234, Germany, Berlin" })).toBeVisible();
    await expect(view.getByRole("link", { name: "M XY 987, Germany, München" })).toBeVisible();
    await view.getByRole("link", { name: "M XY 987, Germany, München" }).click();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("M XY 987");
    await expect(view.locator(".playlist-row")).toHaveCount(1);
    await expect(view.locator(".playlist-row-title")).toHaveText("clip-no-gps.mp4");
    await view.getByRole("link", { name: "B AB 1234, Germany, Berlin" }).click();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("B AB 1234");
    await expect(view.locator(".playlist-row")).toHaveCount(1);
});

test("the German menu names the page Kennzeichen", async ({ page }) => {
    await mockPlates(page);
    await page.goto("/de/plates");
    await waitForView(page);
    await expect(page.getByRole("link", { name: "Kennzeichen" })).toBeVisible();
    await expect(page.locator("#dashbase-platform .plates-page h1")).toHaveText("Kennzeichen");
});

test("a phone keeps every signed-in nav label readable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockPlates(page);
    await page.goto("/de/plates");
    await waitForView(page);
    await expectReadableNavLabels(page);
    await expect(page.locator(".dashbase-topnav").getByRole("link", { name: "Kennzeichen" })).toBeVisible();
    await expect(page.locator(".dashbase-topnav").getByRole("link", { name: "Ausstehend" })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 700 });
    await expectReadableNavLabels(page);
});

test("a signed-in owner still reaches plates from the public gallery", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/en/");
    await waitForView(page);
    await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Plates" })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search plates" })).toHaveCount(0);
});

test("logged-out public and share pages hide owner nav and plate search", async ({ page }) => {
    await mockApi(page, false);
    await page.goto("/en/");
    await waitForView(page);
    await expect(page.locator(".dashbase-topnav")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Plates" })).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "Search plates" })).toHaveCount(0);

    await page.route("**/api/public/shares/token", (route) => route.fulfill({ json: { passwordRequired: true } }));
    await page.goto("/en/s/token");
    await waitForView(page);
    await expect(page.locator(".dashbase-topnav")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Plates" })).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "Search plates" })).toHaveCount(0);
});

test("a phone lists plates first and keeps large tap targets", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockPlates(page);
    await page.goto("/en/plates");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .plates-page");
    const plate = view.getByRole("link", { name: "B AB 1234, Germany, Berlin" });
    await expect(plate).toBeVisible();
    await expect(view.getByRole("heading", { level: 2 })).toHaveCount(0);
    const box = await plate.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    const search = view.getByRole("searchbox", { name: "Search plates" });
    const searchBox = await search.boundingBox();
    expect(searchBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expectReadableNavLabels(page);
    await plate.click();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("B AB 1234");
    await view.getByRole("link", { name: "All plates" }).click();
    await expect(plate).toBeVisible();
});
