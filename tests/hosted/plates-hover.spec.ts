import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";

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

async function pointOnPlate(
    page: Page,
    videoSelector: string,
    box: { x: number; y: number; w: number; h: number },
): Promise<{ x: number; y: number }> {
    return page.evaluate(
        ({ videoSelector, box }) => {
            const video = document.querySelector<HTMLVideoElement>(videoSelector);
            if (!video) throw new Error("missing video");
            const host = video.closest(".video-tile") ?? video;
            const rect = host.getBoundingClientRect();
            const aspect = video.videoWidth / Math.max(1, video.videoHeight);
            const tileAspect = rect.width / Math.max(1, rect.height);
            const disp =
                aspect >= tileAspect
                    ? { x: 0, y: (rect.height - rect.width / aspect) / 2, w: rect.width, h: rect.width / aspect }
                    : { x: (rect.width - rect.height * aspect) / 2, y: 0, w: rect.height * aspect, h: rect.height };
            const frameW = 640;
            const frameH = 360;
            return {
                x: rect.left + disp.x + ((box.x + box.w / 2) / frameW) * disp.w,
                y: rect.top + disp.y + ((box.y + box.h / 2) / frameH) * disp.h,
            };
        },
        { videoSelector, box },
    );
}

async function waitForVideo(page: Page, selector: string): Promise<void> {
    await expect
        .poll(() =>
            page.evaluate((videoSelector) => {
                const video = document.querySelector<HTMLVideoElement>(videoSelector);
                return video && video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.videoWidth : 0;
            }, selector),
        )
        .toBeGreaterThan(0);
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
    await expect(page.getByRole("link", { name: "Plates" })).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "Search plates" })).toHaveCount(0);
    const berlin = await pointOnPlate(page, ".public-player", BERLIN.box);
    await page.mouse.move(berlin.x, berlin.y);
    const callout = page.locator(".plate-callout:not([hidden])");
    await expect(callout).toBeVisible();
    await expect(callout).toContainText("B AB 1234");
    await expect(callout).toContainText("Berlin");
});

test("a share page hover shows the stored reading", async ({ page }) => {
    await mockPublicPlates(page);
    await page.goto(`/en/s/${SHARE_TOKEN}`);
    await waitForView(page);
    await waitForVideo(page, ".public-player");
    await expect(page.getByRole("link", { name: "Plates" })).toHaveCount(0);
    const munich = await pointOnPlate(page, ".public-player", MUNICH.box);
    await page.mouse.move(munich.x, munich.y);
    await expect(page.locator(".plate-callout:not([hidden])")).toContainText("M XY 987");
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
