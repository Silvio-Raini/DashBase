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
const TOGGLE = "#player-video-analysis";
const VEHICLE = '.analysis-layer[data-analysis="vehicles"] .analysis-box';
const PLATE = ".plate-outline";
const PLATE_TOGGLE = "#player-plate-outlines";
const VEHICLE_COLOR = "rgb(88, 86, 214)";
const PLATE_COLOR = "rgb(245, 197, 24)";

/** Boxes the detector finds in the fixture, held for the whole clip. */
const VEHICLES = [
    [0.4244, 0.7547, 0.112, 0.1736],
    [0.5606, 0.7807, 0.0817, 0.0921],
    [0.5332, 0.7694, 0.0271, 0.0462],
    [0.3102, 0.7951, 0.0423, 0.0405],
].map((box) => Array.from({ length: 12 }, (_, i) => [i / 2, ...box]));
const PLATE_READING = {
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.9,
    startSec: 0,
    endSec: 6,
    box: { x: 452, y: 465, w: 22, h: 12 },
};

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockDistance(page: Page, segments: unknown, options: MockClipOptions = {}): Promise<void> {
    await mockApi(page, true, true, VIDEO, { durationSec: 6, ...options });
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) => route.fulfill({ json: { segments } }));
}

async function mockAnalysis(page: Page, readings: unknown[] = [PLATE_READING]): Promise<void> {
    await mockApi(page, true, true, VIDEO, { durationSec: 6 });
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) =>
        route.fulfill({ json: { segments: SEGMENTS, vehicles: VEHICLES } }),
    );
    await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
        route.fulfill({ json: { width: 960, height: 540, readings } }),
    );
}

/** The first vehicle box encloses the plate, in its own color. */
async function expectBothKinds(page: Page): Promise<void> {
    await expect(page.locator(VEHICLE)).toHaveCount(VEHICLES.length);
    await expect(page.locator(PLATE)).toHaveCount(1);
    await expect(page.locator(VEHICLE).first()).toHaveCSS("outline-color", VEHICLE_COLOR);
    await expect(page.locator(PLATE)).toHaveCSS("outline-color", PLATE_COLOR);
    const vehicle = (await page.locator(VEHICLE).first().boundingBox())!;
    const plate = (await page.locator(PLATE).boundingBox())!;
    expect(plate.x).toBeGreaterThan(vehicle.x);
    expect(plate.y).toBeGreaterThan(vehicle.y);
    expect(plate.x + plate.width).toBeLessThan(vehicle.x + vehicle.width);
    expect(plate.y + plate.height).toBeLessThan(vehicle.y + vehicle.height);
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
    await expect(page.locator(TOGGLE)).toBeHidden();
});

test("the video analysis and plate toggles outline vehicles and plates side by side", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAnalysis(page);
    await open(page, "de/library");
    await seek(page, 1);
    const toggle = page.getByRole("button", { name: "Videoanalyse" });
    await expect(toggle).toHaveText("Videoanalyse");
    await expect(toggle.locator("span")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(BADGE)).toBeVisible();
    await expect(page.locator(".analysis-box")).toHaveCount(0);

    await toggle.click();
    await page.locator(PLATE_TOGGLE).click();
    await expectBothKinds(page);
    await page.mouse.move(700, 100);
    await shot(page, "video-analysis-desktop");

    await page.locator("#player-export").click();
    await expect(page.locator("body")).toHaveClass(/export-mode/);
    await expect(page.locator(".analysis-box")).toHaveCount(0);
    await page.locator("#export-panel-close").click();
    await expectBothKinds(page);

    await toggle.click();
    await expect(page.locator(".analysis-box")).toHaveCount(0);
    await expect(page.locator(BADGE)).toBeVisible();
});

test("vehicles alone offer the video analysis toggle", async ({ page }) => {
    await mockAnalysis(page, []);
    await open(page);
    const toggle = page.getByRole("button", { name: "Video analysis" });
    await expect(toggle).toHaveAttribute("title", "Video analysis");
    await toggle.click();
    await expect(page.locator(VEHICLE)).toHaveCount(VEHICLES.length);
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

    test("the overflow menu switches the video analysis", async ({ page }) => {
        await mockAnalysis(page);
        await open(page, "de/library");
        await seek(page, 1);
        await expect(page.locator(TOGGLE)).toHaveAttribute("data-overflow-hidden", "true");
        await expect(page.locator(".analysis-box")).toHaveCount(0);
        await page.locator("#player-overflow").tap();
        const entry = page.locator("#player-overflow-menu").getByRole("button", { name: "Videoanalyse" });
        await expect(page.locator(TOGGLE)).toHaveAttribute("aria-pressed", "false");
        await entry.tap();
        await page.locator("#player-overflow").tap();
        await page.locator("#player-overflow-menu").getByRole("button", { name: "Kennzeichen hervorheben" }).tap();
        await expectBothKinds(page);
        await shot(page, "video-analysis-phone");
    });
});
