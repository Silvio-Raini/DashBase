import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";
import { pointOnPlate, waitForVideo } from "./_plates.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|404)/] });

const SHARE_TOKEN = "plate-share";

const BERLIN = {
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.91,
    startSec: 0,
    endSec: 3,
    box: { x: 40, y: 140, w: 180, h: 50 },
};

const MUNICH = {
    number: "M XY 987",
    country: "DE",
    city: "München",
    confidence: 0.42,
    startSec: 0,
    endSec: 3,
    box: { x: 420, y: 140, w: 180, h: 50 },
};

const PLATES = { width: 640, height: 360, readings: [BERLIN, MUNICH] };

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockOwnerPlates(page: Page): Promise<void> {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) => route.fulfill({ json: PLATES }));
}

async function mockPublicPlates(page: Page): Promise<void> {
    await mockApi(page, false);
    await page.route("**/api/public/videos/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `/api/public/videos/${ASSET_ID}`) {
            return route.fulfill({
                json: {
                    video: {
                        id: ASSET_ID,
                        title: "Plate clip",
                        description: "",
                        filename: "clip-no-gps.mp4",
                        durationSec: 3,
                        trimStartSec: null,
                        trimEndSec: null,
                        recordedAt: "2026-01-01T10:00:00.000Z",
                        hasPoster: false,
                        visibility: "public",
                    },
                },
            });
        }
        if (path === `/api/public/videos/${ASSET_ID}/content`) return fulfillVideo(route, CLIP);
        if (path === `/api/public/videos/${ASSET_ID}/plates`) return route.fulfill({ json: PLATES });
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await page.route("**/api/public/shares/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `/api/public/shares/${SHARE_TOKEN}`) {
            return route.fulfill({
                json: {
                    share: {
                        allowDownload: false,
                        assets: [
                            {
                                id: ASSET_ID,
                                filename: "clip-no-gps.mp4",
                                contentType: "video/mp4",
                                durationSec: 3,
                                trimStartSec: null,
                                trimEndSec: null,
                            },
                        ],
                    },
                },
            });
        }
        if (path === `/api/public/shares/${SHARE_TOKEN}/assets/${ASSET_ID}`) return fulfillVideo(route, CLIP);
        if (path === `/api/public/shares/${SHARE_TOKEN}/assets/${ASSET_ID}/plates`) {
            return route.fulfill({ json: PLATES });
        }
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
}

async function expectReadableNavLabels(page: Page): Promise<void> {
    const nav = page.locator(".dashbase-topnav");
    await expect(nav).toBeVisible();
    const navBox = await nav.boundingBox();
    expect(navBox).not.toBeNull();
    for (const link of await nav.locator("a").all()) {
        const box = await link.boundingBox();
        if (!box || !navBox) continue;
        const visible = Math.max(0, Math.min(box.x + box.width, navBox.x + navBox.width) - Math.max(box.x, navBox.x));
        const label = (await link.textContent())?.trim() ?? "";
        expect(label.length).toBeGreaterThan(1);
        if (visible <= 1) continue;
        const whole = visible + 1 >= box.width;
        expect(whole || visible > 32, label).toBe(true);
    }
}

test("desktop hover in the editor shows the plate under the pointer", async ({ page }) => {
    await mockOwnerPlates(page);
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await waitForVideo(page, "#player");
    const berlin = await pointOnPlate(page, "#player", BERLIN.box);
    await page.mouse.move(berlin.x, berlin.y);
    const callout = page.locator(".plate-callout:not([hidden])");
    await expect(callout).toBeVisible();
    await expect(callout).toContainText("B AB 1234");
    await expect(callout).toContainText("Germany");
    await expect(callout).toContainText("Berlin");
    const munich = await pointOnPlate(page, "#player", MUNICH.box);
    await page.mouse.move(munich.x, munich.y);
    await expect(callout).toContainText("M XY 987");
    await expect(callout).toContainText("München");
    await expect(callout).toContainText("This number is not surely readable.");
    await expect(callout).not.toContainText("B AB 1234");
});

test("the public gallery hover shows a plate and keeps owner search off the page", async ({ page }) => {
    await mockPublicPlates(page);
    await page.goto(`/en/v/${ASSET_ID}`);
    await waitForView(page);
    await waitForVideo(page, ".public-player");
    await expect(page.locator(".dashbase-topnav")).toHaveCount(0);
    await expect(page.locator("#player-video-analysis")).toBeHidden();
    await expect(page.locator("#player-video-analysis-options-wrap")).toBeHidden();
    await expect(page.locator(".plate-outline")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Plates" })).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "Search plates" })).toHaveCount(0);
    const berlin = await pointOnPlate(page, ".public-player", BERLIN.box);
    await page.mouse.move(berlin.x, berlin.y);
    const callout = page.locator(".plate-callout:not([hidden])");
    await expect(callout).toBeVisible();
    await expect(callout).toContainText("B AB 1234");
    await expect(callout).toContainText("Berlin");
    await page.mouse.click(berlin.x, berlin.y, { button: "right" });
    await expect(page.locator(".plate-menu")).toHaveCount(0);
});

test("a share page hover shows the stored reading", async ({ page }) => {
    await mockPublicPlates(page);
    await page.goto(`/en/s/${SHARE_TOKEN}`);
    await waitForView(page);
    await waitForVideo(page, ".public-player");
    await expect(page.getByRole("link", { name: "Plates" })).toHaveCount(0);
    await expect(page.locator("#player-video-analysis")).toBeHidden();
    await expect(page.locator("#player-video-analysis-options-wrap")).toBeHidden();
    await expect(page.locator(".plate-outline")).toHaveCount(0);
    const munich = await pointOnPlate(page, ".public-player", MUNICH.box);
    await page.mouse.move(munich.x, munich.y);
    await expect(page.locator(".plate-callout:not([hidden])")).toContainText("M XY 987");
    await page.mouse.click(munich.x, munich.y, { button: "right" });
    await expect(page.locator(".plate-menu")).toHaveCount(0);
});

test("public hover follows the stored box history", async ({ page }) => {
    await mockPublicPlates(page);
    const moving = {
        ...BERLIN,
        boxHistory: [
            { t: 0, ...BERLIN.box },
            { t: 1, ...BERLIN.box, x: 230 },
            { t: 2, ...MUNICH.box },
            { t: 3, ...MUNICH.box },
        ],
    };
    await page.route(`**/api/public/videos/${ASSET_ID}/plates`, (route) =>
        route.fulfill({ json: { ...PLATES, readings: [moving] } }),
    );
    await page.goto(`/en/v/${ASSET_ID}`);
    await waitForView(page);
    await waitForVideo(page, ".public-player");
    await page.locator(".public-player").evaluate(async (video: HTMLVideoElement) => {
        video.pause();
        const done = new Promise((resolve) => video.addEventListener("seeked", resolve, { once: true }));
        video.currentTime = 2.5;
        await done;
    });
    const callout = page.locator(".plate-callout:not([hidden])");
    const now = await pointOnPlate(page, ".public-player", MUNICH.box);
    await page.mouse.move(now.x, now.y);
    await expect(callout).toContainText("B AB 1234");
    const before = await pointOnPlate(page, ".public-player", BERLIN.box);
    await page.mouse.move(before.x, before.y);
    await expect(callout).toHaveCount(0);
});

test.describe("phone tap", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("a phone tap opens and closes the reading without toggling play", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await mockOwnerPlates(page);
        await page.goto(`/de/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await waitForVideo(page, "#player");
        await expectReadableNavLabels(page);
        const paused = await page.evaluate(() => document.querySelector<HTMLVideoElement>("#player")?.paused ?? true);
        await page.locator("#player").scrollIntoViewIfNeeded();
        const berlin = await pointOnPlate(page, "#player", BERLIN.box);
        await page.touchscreen.tap(berlin.x, berlin.y);
        const callout = page.locator(".plate-callout:not([hidden])");
        await expect(callout).toBeVisible();
        await expect(callout).toContainText("B AB 1234");
        await expect(callout).toContainText("Deutschland");
        expect(await page.evaluate(() => document.querySelector<HTMLVideoElement>("#player")?.paused ?? true)).toBe(
            paused,
        );
        const berlinAgain = await pointOnPlate(page, "#player", BERLIN.box);
        await page.touchscreen.tap(berlinAgain.x, berlinAgain.y);
        await expect(callout).toBeHidden();
        expect(await page.evaluate(() => document.querySelector<HTMLVideoElement>("#player")?.paused ?? true)).toBe(
            paused,
        );
    });

    test("a later phone tap on another plate opens that reading", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await mockOwnerPlates(page);
        await page.goto(`/en/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await waitForVideo(page, "#player");
        await expect(page.locator("#video-grid .plate-callout").first()).toBeAttached();
        await page.locator("#player").scrollIntoViewIfNeeded();
        const callout = page.locator(".plate-callout:not([hidden])");
        const munich = await pointOnPlate(page, "#player", MUNICH.box);
        await page.touchscreen.tap(munich.x, munich.y);
        await expect(callout).toContainText("M XY 987");
        await page.locator(".dashbase-library-detail-head h2").tap();
        await expect(callout).toBeHidden();
        // Reaching that title in the recording details scrolls the player away.
        await page.locator("#player").scrollIntoViewIfNeeded();
        const berlin = await pointOnPlate(page, "#player", BERLIN.box);
        await page.touchscreen.tap(berlin.x, berlin.y);
        await expect(callout).toContainText("B AB 1234");
    });

    test("a phone tap on the public player shows the hit plate", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await mockPublicPlates(page);
        await page.goto(`/de/v/${ASSET_ID}`);
        await waitForView(page);
        await waitForVideo(page, ".public-player");
        const paused = await page.evaluate(
            () => document.querySelector<HTMLVideoElement>(".public-player")?.paused ?? true,
        );
        const berlin = await pointOnPlate(page, ".public-player", BERLIN.box);
        await page.touchscreen.tap(berlin.x, berlin.y);
        await expect(page.locator(".plate-callout:not([hidden])")).toContainText("B AB 1234");
        expect(
            await page.evaluate(() => document.querySelector<HTMLVideoElement>(".public-player")?.paused ?? true),
        ).toBe(paused);
    });
});
