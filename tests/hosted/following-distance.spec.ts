import { statSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, pausePlayback, presetLocalStorage, shot, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, type MockClipOptions, mockApi, waitForCloudPlayback } from "./_api.js";
import { waitForVideo } from "./_plates.js";

const VIDEO = path.join(CLIP, "../../following-distance/vehicle-ahead.mp4");
const REAR_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const FRONT = '.video-tile[data-channel="front"]';
const REAR = '.video-tile[data-channel="rear"]';
const BADGE = ".following-distance";
const VALUE = ".following-distance__value";

function stretch(from: number, to: number, meters: number) {
    return Array.from({ length: (to - from) * 2 + 1 }, (_, i) => ({ t: from + i / 2, meters }));
}

const SEGMENTS = [stretch(0, 2, 7), stretch(4, 5.5, 18)];

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockDistance(page: Page, segments: unknown, options: MockClipOptions = {}): Promise<void> {
    await mockApi(page, true, true, VIDEO, { durationSec: 6, ...options });
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) => route.fulfill({ json: { segments } }));
}

async function open(page: Page, route = "en/library"): Promise<void> {
    await page.goto(`/${route}?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await waitForVideo(page, "#player");
    await pausePlayback(page);
}

async function seek(page: Page, time: number): Promise<void> {
    await page.locator("#player").evaluate(async (video: HTMLVideoElement, at) => {
        const done = new Promise((resolve) => video.addEventListener("seeked", resolve, { once: true }));
        video.currentTime = at;
        await done;
    }, time);
}

async function expectInsideTile(page: Page): Promise<void> {
    const tile = (await page.locator(FRONT).boundingBox())!;
    const badge = (await page.locator(BADGE).boundingBox())!;
    expect(badge.x).toBeGreaterThanOrEqual(tile.x);
    expect(badge.y).toBeGreaterThanOrEqual(tile.y);
    expect(badge.x + badge.width).toBeLessThanOrEqual(tile.x + tile.width / 2);
    expect(badge.y + badge.height).toBeLessThanOrEqual(tile.y + tile.height / 2);
}

test("the player shows the estimated distance only where one is known", async ({ page }) => {
    await mockDistance(page, SEGMENTS);
    await open(page);
    await seek(page, 1);
    await expect(page.locator(BADGE)).toBeVisible();
    await expect(page.locator(BADGE)).toContainText("Distance ahead");
    await expect(page.locator(VALUE)).toHaveText("about 7 m");
    await expect(page.locator(BADGE)).toContainText("Estimated distance to the vehicle ahead: about 7 m");
    await expectInsideTile(page);

    await seek(page, 3);
    await expect(page.locator(BADGE)).toBeHidden();

    await seek(page, 3.7);
    await page.locator("#player-play").click();
    await expect(page.locator(VALUE), "playback runs into the next stretch").toHaveText("about 18 m");
    await expect(page.locator(BADGE)).toBeVisible();
});

test("the estimate follows the saved cut and stays out of the export preview", async ({ page }) => {
    await mockDistance(page, SEGMENTS, { overlay: { trimStartSec: 4, trimEndSec: 6 } });
    await open(page);
    await expect(page.locator(VALUE)).toHaveText("about 18 m");

    await page.locator("#player-fullscreen").click();
    await expect(page.locator("#player-wrap")).toHaveClass(/player-expanded/);
    await expect(page.locator(BADGE)).toBeVisible();
    await page.locator("#player-fullscreen-exit").click();

    await page.locator("#player-export").click();
    await expect(page.locator("body")).toHaveClass(/export-mode/);
    await expect(page.locator(BADGE)).toBeHidden();
    await page.locator("#export-panel-close").click();
    await expect(page.locator(BADGE)).toBeVisible();
});

test("a pending recording shows the estimate in German", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockDistance(page, SEGMENTS, { reviewStatus: "pending" });
    await open(page, "de/pending");
    await seek(page, 1);
    await expect(page.locator(BADGE)).toContainText("Abstand nach vorn");
    await expect(page.locator(VALUE)).toHaveText("ca. 7 m");
    await shot(page, "following-distance-desktop");
});

test("only the front camera of a capture carries the estimate", async ({ page }) => {
    await mockDistance(page, SEGMENTS);
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [{ id: ASSET_ID }, { id: REAR_ID }] } }),
    );
    let rearRequests = 0;
    await page.route(`**/api/assets/${REAR_ID}**`, (route) => {
        const rest = new URL(route.request().url()).pathname.replace(`/api/assets/${REAR_ID}`, "");
        if (rest === "/content") return fulfillVideo(route, VIDEO);
        if (rest === "/following-distance") {
            rearRequests += 1;
            return route.fulfill({ json: { segments: SEGMENTS } });
        }
        if (rest === "/plates") return route.fulfill({ json: { width: 960, height: 540, readings: [] } });
        if (rest === "/gps") return route.fulfill({ json: { points: [] } });
        if (rest !== "") return route.fulfill({ json: {} });
        return route.fulfill({
            json: {
                asset: {
                    id: REAR_ID,
                    filename: "rear.mp4",
                    contentType: "video/mp4",
                    byteSize: statSync(VIDEO).size,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "approved",
                    hasPoster: false,
                    hasGps: false,
                    durationSec: 6,
                    recordedAt: "2026-01-01T10:00:00.000Z",
                    channel: "rear",
                    overlay: {},
                },
            },
        });
    });
    await open(page);
    await waitForVideo(page, "#player-rear");
    await seek(page, 1);
    await expect(page.locator(`${FRONT} ${BADGE}`)).toBeVisible();
    await expect(page.locator(BADGE)).toHaveCount(1);
    expect(rearRequests).toBe(0);

    await page.locator(REAR).click();
    await expect(page.locator(FRONT)).toHaveAttribute("data-role", "thumb");
    await expect(page.locator(BADGE)).toBeHidden();
    await page.locator(FRONT).click();
    await expect(page.locator(BADGE)).toBeVisible();
});

test("a recording without an estimate shows nothing", async ({ page }) => {
    await mockDistance(page, []);
    const answered = page.waitForResponse(`**/api/assets/${ASSET_ID}/following-distance`);
    await open(page);
    await answered;
    await expect(page.locator(BADGE)).toHaveCount(0);
});

test.describe("when the estimate cannot be loaded", () => {
    test.use({ tolerateConsole: [/Failed to load resource|following distance unavailable/] });

    test("playback goes on without it", async ({ page }) => {
        await mockApi(page, true, true, VIDEO, { durationSec: 6 });
        await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) =>
            route.fulfill({ status: 500, json: { error: "server_error" } }),
        );
        await open(page);
        await seek(page, 1);
        await page.locator("#player-play").click();
        await expect
            .poll(() => page.locator("#player").evaluate((video: HTMLVideoElement) => video.currentTime))
            .toBeGreaterThan(1.5);
        await expect(page.locator(BADGE)).toHaveCount(0);
    });
});

test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("the estimate fits on the picture", async ({ page }) => {
        await mockDistance(page, SEGMENTS);
        await open(page, "de/library");
        await seek(page, 1);
        await expect(page.locator(VALUE)).toHaveText("ca. 7 m");
        await expectInsideTile(page);
        await shot(page, "following-distance-phone");
        await seek(page, 3);
        await expect(page.locator(BADGE)).toBeHidden();
    });
});
