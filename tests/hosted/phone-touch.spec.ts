import type { Locator, Page } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";

test.use({
    hasTouch: true,
    isMobile: true,
    tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/],
});

const GPS = [
    { lat: 52.0, lon: 13.0, t: 0 },
    { lat: 52.1, lon: 13.1, t: 1 },
    { lat: 52.2, lon: 13.2, t: 2 },
    { lat: 52.3, lon: 13.3, t: 3 },
];

const APPROVED = {
    durationSec: 3,
    overlay: { trimStartSec: 1, trimEndSec: 2 },
    gpsPoints: GPS,
};

const PLAYLIST_ID = "1f8fad5b-d9cb-469f-a165-70867728950e";

const PUBLIC_VIDEO = {
    id: ASSET_ID,
    title: "Cut clip",
    description: "Saved cut of a three-second file",
    filename: "clip-no-gps.mp4",
    durationSec: 3,
    trimStartSec: 1,
    trimEndSec: 2,
    recordedAt: "2026-01-01T10:00:00.000Z",
    hasPoster: false,
    visibility: "public" as const,
};

const VIEWPORTS = [
    { name: "portrait phone", width: 390, height: 844 },
    { name: "short landscape", width: 844, height: 390 },
    { name: "narrow phone", width: 320, height: 700 },
] as const;

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function expectTapSize(target: Locator, min: number, label: string): Promise<void> {
    await expect(target, label).toBeVisible();
    const box = await target.boundingBox();
    expect(box, label).not.toBeNull();
    expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(min);
    expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(min);
}

async function mockPlaylists(page: Page): Promise<void> {
    await page.route("**/api/collections", (route) =>
        route.fulfill({
            json: {
                collections: [
                    { id: "trip", name: "Trip", visibility: "private", createdAt: "2026-01-01T10:00:00.000Z" },
                ],
            },
        }),
    );
}

async function mockPublicGallery(page: Page): Promise<void> {
    await mockApi(page, false);
    await page.route("**/api/public/gallery", (route) =>
        route.fulfill({
            json: {
                videos: [PUBLIC_VIDEO],
                playlists: [{ id: PLAYLIST_ID, name: "Trip", visibility: "public" }],
            },
        }),
    );
    await page.route("**/api/public/videos/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `/api/public/videos/${ASSET_ID}`) return route.fulfill({ json: { video: PUBLIC_VIDEO } });
        if (path === `/api/public/videos/${ASSET_ID}/content`) return fulfillVideo(route, CLIP);
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await page.route("**/api/public/playlists/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `/api/public/playlists/${PLAYLIST_ID}`) {
            return route.fulfill({
                json: { playlist: { id: PLAYLIST_ID, name: "Trip", visibility: "public" }, videos: [PUBLIC_VIDEO] },
            });
        }
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
}

for (const viewport of VIEWPORTS) {
    test(`library cards keep large tap targets on ${viewport.name}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await mockApi(page, true, true, CLIP, APPROVED);
        await page.goto("/en/#/library");
        await waitForView(page);
        await expect.poll(() => new URL(page.url()).pathname).toBe("/en/library");

        const card = page.locator("#dashbase-platform .media-card").first();
        const thumb = card.locator(".media-thumb");
        await expectTapSize(thumb, 44, "library card");
        const actions = card.locator(".media-actions .icon-action");
        await expect(actions).toHaveCount(4);
        for (let i = 0; i < 4; i += 1) {
            await expectTapSize(actions.nth(i), 44, `library action ${i + 1}`);
        }
        await actions.first().tap();
        await waitForCloudPlayback(page);
    });

    test(`public gallery and playlist chips keep large tap targets on ${viewport.name}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await mockPublicGallery(page);
        await page.goto("/en/");
        await waitForView(page);

        const chip = page.locator(".public-playlist-chip");
        await expect(chip).toHaveText("Trip");
        await expectTapSize(chip, 44, "playlist chip");
        await chip.tap();
        await expect(page.getByRole("heading", { name: "Trip" })).toBeVisible();
        await page.getByRole("link", { name: "Back" }).tap();
        await expect(chip).toBeVisible();
        const card = page.locator(".public-card");
        await expectTapSize(card, 44, "public gallery card");
        await card.tap();
        await expect(page.locator(".public-player-shell")).toBeVisible();
    });

    test(`trim fields and From here / To here are 44 px on ${viewport.name}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await mockApi(page, true, true, CLIP, APPROVED);
        await page.goto(`/en/#/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await expect
            .poll(() => `${new URL(page.url()).pathname}${new URL(page.url()).search}`)
            .toBe(`/en/library?assets=${ASSET_ID}`);
        const recut = page.locator("#player-export");
        const fallback = page.locator("#player-primary-fallback");
        if (await recut.isVisible()) await recut.click();
        else await fallback.click();
        await expect(page.locator("#export-trim-bar")).toBeVisible();

        const inputs = page.locator("#export-trim-bar input");
        await expect(inputs).toHaveCount(2);
        await expectTapSize(inputs.nth(0), 44, "clip start");
        await expectTapSize(inputs.nth(1), 44, "clip end");
        await expectTapSize(page.getByRole("button", { name: "From here" }), 44, "From here");
        await expectTapSize(page.getByRole("button", { name: "To here" }), 44, "To here");
        await page.getByRole("button", { name: "From here" }).tap();
        await expect(page.locator("#export-panel-actions")).toBeVisible();
    });

    test(`playlist rows in the details form are 44 px on ${viewport.name}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await mockApi(page, true, true, CLIP, APPROVED);
        await mockPlaylists(page);
        await page.goto(`/en/#/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await expect
            .poll(() => `${new URL(page.url()).pathname}${new URL(page.url()).search}`)
            .toBe(`/en/library?assets=${ASSET_ID}`);
        await page.locator("#topbar-burger").click();
        const row = page.locator(".dashbase-library-detail-playlist");
        await expect(row).toHaveCount(1);
        await expect(row).toContainText("Trip");
        const box = await row.boundingBox();
        expect(box, "playlist row").not.toBeNull();
        expect(box!.height, "playlist row height").toBeGreaterThanOrEqual(44);
        await row.tap();
        await expect(row.locator("input")).toBeChecked();
    });
}
