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
const LABEL = ".following-distance__badge";
const LINE = ".following-distance__line";
const VALUE = ".following-distance__value";

/** Lower middle of the pickup in the fixture, and of the small car beside it. */
const NEAR = { x: 0.48, y: 0.925 };
const FAR = { x: 0.547, y: 0.812 };

function stretch(from: number, to: number, meters: number, at = NEAR) {
    return Array.from({ length: (to - from) * 2 + 1 }, (_, i) => ({ t: from + i / 2, meters, ...at }));
}

const SEGMENTS = [stretch(0, 2, 7), stretch(4, 5.5, 18, FAR)];
const TOGGLE = "#player-video-analysis";
const VEHICLE = '.analysis-layer[data-analysis="vehicles"] .analysis-box';
const PLATE = ".plate-outline";
const PLATE_TOGGLE = "#player-plate-outlines";
const VEHICLE_COLOR = "rgb(88, 86, 214)";
const PLATE_COLOR = "rgb(245, 197, 24)";

/** Boxes the detector finds in the fixture, the pickup ahead first, held for the whole clip. */
const VEHICLES = [
    ["truck", 0.4232, 0.7482, 0.1131, 0.1763],
    ["car", 0.5607, 0.7768, 0.0817, 0.0929],
    ["car", 0.8433, 0.7033, 0.0661, 0.0642],
    ["car", 0, 0.7644, 0.046, 0.0721],
    ["car", 0.8543, 0.7209, 0.1457, 0.2791],
    ["car", 0.6491, 0.7575, 0.0781, 0.0617],
    ["car", 0.533, 0.7678, 0.0273, 0.0438],
    ["car", 0.3657, 0.7891, 0.0354, 0.0417],
    ["car", 0.3109, 0.7932, 0.0388, 0.0395],
    ["car", 0.3432, 0.7912, 0.0297, 0.0361],
].map(([kind, ...box]) => ({ kind, samples: Array.from({ length: 12 }, (_, i) => [i / 2, ...box]) }));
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
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) =>
        route.fulfill({ json: { segments, facing: "front" } }),
    );
}

async function mockAnalysis(
    page: Page,
    readings: unknown[] = [PLATE_READING],
    options: MockClipOptions = {},
    segments: unknown = SEGMENTS,
    vehicles: unknown = VEHICLES,
): Promise<void> {
    await mockApi(page, true, true, VIDEO, { durationSec: 6, ...options });
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) =>
        route.fulfill({ json: { segments, vehicles, facing: "front" } }),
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

/** Waits until the estimate is loaded, so that a hidden line is a choice and not a delay. */
async function expectNoLine(page: Page): Promise<void> {
    await expect(page.locator(BADGE)).toHaveCount(1);
    await expect(page.locator(BADGE)).toBeHidden();
    await expect(page.locator(LABEL)).toBeHidden();
}

/** The line runs from the bottom middle of the 16:9 picture to `target`, with its label on or beside it. */
async function expectLine(page: Page, target: { x: number; y: number }): Promise<void> {
    await expect(page.locator(BADGE)).toBeVisible();
    await expect(page.locator(LINE)).toHaveCSS("stroke", VEHICLE_COLOR);
    const tile = (await page.locator(FRONT).boundingBox())!;
    const w = Math.min(tile.width, (tile.height * 16) / 9);
    const h = (w * 9) / 16;
    const left = tile.x + (tile.width - w) / 2;
    const top = tile.y + (tile.height - h) / 2;
    const ends = () =>
        page.locator(LINE).evaluate((path: SVGPathElement) => {
            const box = path.ownerSVGElement!.getBoundingClientRect();
            const [x1, y1, x2, y2] = path
                .getAttribute("d")!
                .match(/-?[\d.]+/g)!
                .map(Number);
            return [box.x + x1!, box.y + y1!, box.x + x2!, box.y + y2!];
        });
    await expect.poll(async () => Math.abs((await ends())[3]! - (top + target.y * h))).toBeLessThan(2);
    const [x1, y1, x2, y2] = await ends();
    expect(Math.abs(x1! - (left + w / 2))).toBeLessThan(2);
    expect(Math.abs(y1! - (top + h))).toBeLessThan(2);
    expect(Math.abs(x2! - (left + target.x * w))).toBeLessThan(2);

    const label = (await page.locator(LABEL).boundingBox())!;
    expect(label.x).toBeGreaterThanOrEqual(tile.x);
    expect(label.y).toBeGreaterThanOrEqual(tile.y);
    expect(label.x + label.width).toBeLessThanOrEqual(tile.x + tile.width);
    expect(label.y + label.height).toBeLessThanOrEqual(tile.y + tile.height);
    const midX = (x1! + x2!) / 2;
    const midY = (y1! + y2!) / 2;
    expect(Math.abs(label.y + label.height / 2 - midY), "label level with the line").toBeLessThan(label.height);
    expect(label.x - midX, "label close to the line").toBeLessThan(40);
    expect(label.x + label.width).toBeGreaterThan(midX);
}

test("an estimate alone offers the toggle, and the player shows it only where one is known", async ({ page }) => {
    await mockDistance(page, SEGMENTS);
    await open(page);
    await seek(page, 1);
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-pressed", "false");
    await expectNoLine(page);
    await page.locator(TOGGLE).click();
    await expect(page.locator(BADGE)).toBeVisible();
    await expect(page.locator(BADGE)).toContainText("Distance ahead");
    await expect(page.locator(VALUE)).toHaveText("about 7 m");
    await expect(page.locator(BADGE)).toContainText("Estimated distance to the vehicle ahead: about 7 m");
    await expectLine(page, NEAR);

    await seek(page, 3);
    await expect(page.locator(BADGE)).toBeHidden();

    await seek(page, 3.7);
    await page.locator("#player-play").click();
    await expect(page.locator(VALUE), "playback runs into the next stretch").toHaveText("about 18 m");
    await expect(page.locator(BADGE)).toBeVisible();
    await expectLine(page, FAR);

    await pausePlayback(page);
    await seek(page, 1);
    await expectLine(page, NEAR);
    await page.locator(TOGGLE).click();
    await expectNoLine(page);
    await seek(page, 4.5);
    await expectNoLine(page);
    await page.locator(TOGGLE).click();
    await expect(page.locator(VALUE), "switching on again shows the current moment").toHaveText("about 18 m");
    await expectLine(page, FAR);
});

test("the estimate follows the saved cut and stays out of the export preview", async ({ page }) => {
    await mockDistance(page, SEGMENTS, { overlay: { trimStartSec: 4, trimEndSec: 6 } });
    await open(page);
    await page.locator(TOGGLE).click();
    await expect(page.locator(VALUE)).toHaveText("about 18 m");

    await page.locator("#player-fullscreen").click();
    await expect(page.locator("#player-wrap")).toHaveClass(/player-expanded/);
    await expect(page.locator(BADGE)).toBeVisible();
    await expectLine(page, FAR);
    await page.locator("#player-fullscreen-exit").click();

    await page.locator("#player-export").click();
    await expect(page.locator("body")).toHaveClass(/export-mode/);
    await expect(page.locator(BADGE)).toBeHidden();
    await page.locator("#export-panel-close").click();
    await expect(page.locator(BADGE)).toBeVisible();
});

test("a pending recording shows the estimate in German", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAnalysis(page, [], { reviewStatus: "pending" });
    await open(page, "de/pending");
    await seek(page, 1);
    await expectNoLine(page);
    await page.locator(TOGGLE).click();
    await expect(page.locator(BADGE)).toContainText("Abstand nach vorn");
    await expect(page.locator(VALUE)).toHaveText("ca. 7 m");
    await expectLine(page, NEAR);
    await shot(page, "following-distance-desktop");
});

test("the label of a long line sits on its middle", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const high = { x: 0.52, y: 0.6 };
    await mockDistance(page, [stretch(0, 5.5, 25, high)]);
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await expectLine(page, high);
    const tile = (await page.locator(FRONT).boundingBox())!;
    const label = (await page.locator(LABEL).boundingBox())!;
    expect(label.x).toBeLessThan(tile.x + tile.width / 2);
    expect(label.x + label.width).toBeGreaterThan(tile.x + tile.width / 2);
});

for (const [surface, reviewStatus] of [
    ["pending", "pending"],
    ["library", "approved"],
] as const) {
    test(`${surface}: plates alone and vehicles alone each have their toggle`, async ({ page }) => {
        await mockAnalysis(page, [PLATE_READING], { reviewStatus }, [], []);
        await open(page, `en/${surface}`);
        await seek(page, 1);
        await expect(page.locator(TOGGLE)).toBeHidden();
        await page.locator(PLATE_TOGGLE).click();
        await expect(page.locator(PLATE)).toHaveCount(1);
        await page.locator(PLATE_TOGGLE).click();

        await mockAnalysis(page, [], { reviewStatus }, []);
        await open(page, `en/${surface}`);
        await seek(page, 1);
        await expect(page.locator(TOGGLE)).toHaveAttribute("aria-pressed", "false");
        await page.locator(TOGGLE).click();
        await expect(page.locator(VEHICLE)).toHaveCount(VEHICLES.length);
    });
}

test("the rear camera shows the estimate only in the large view", async ({ page }) => {
    await mockDistance(page, SEGMENTS);
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [{ id: ASSET_ID }, { id: REAR_ID }] } }),
    );
    await page.route(`**/api/assets/${REAR_ID}**`, (route) => {
        const rest = new URL(route.request().url()).pathname.replace(`/api/assets/${REAR_ID}`, "");
        if (rest === "/content") return fulfillVideo(route, VIDEO);
        if (rest === "/following-distance") {
            return route.fulfill({ json: { segments: SEGMENTS, facing: "rear" } });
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
    await page.locator(TOGGLE).click();
    await expect(page.locator(`${FRONT} ${BADGE}`)).toBeVisible();
    await expect(page.locator(`${FRONT} ${BADGE}`)).toContainText("Distance ahead");
    await expect(page.locator(`${REAR} ${BADGE}`)).toBeHidden();

    await page.locator(REAR).click();
    await expect(page.locator(FRONT)).toHaveAttribute("data-role", "thumb");
    await expect(page.locator(`${FRONT} ${BADGE}`)).toBeHidden();
    await expect(page.locator(`${REAR} ${BADGE}`)).toBeVisible();
    await expect(page.locator(`${REAR} ${BADGE}`)).toContainText("Distance behind");
    await expect(page.locator(`${REAR} ${VALUE}`)).toHaveText("about 7 m");

    await page.keyboard.press("v");
    await expect(page.locator(REAR)).toHaveAttribute("data-role", "equal");
    await expect(page.locator(`${FRONT} ${BADGE}`)).toBeVisible();
    await expect(page.locator(`${REAR} ${BADGE}`)).toBeVisible();

    await page.locator(FRONT).click();
    await expect(page.locator(`${FRONT} ${BADGE}`)).toBeVisible();
    await expect(page.locator(`${REAR} ${BADGE}`)).toBeHidden();

    await page.locator(REAR).click();
    await page.locator("#player-video-analysis-options").click();
    const distance = page.locator('#player-video-analysis-panel [data-option="showDistance"]');
    await expect(distance).toContainText("Distance");
    await expect(distance).toHaveAttribute("aria-checked", "true");
    await distance.click();
    await expect(page.locator(`${REAR} ${BADGE}`)).toBeHidden();
    await expect(page.locator(`${FRONT} ${BADGE}`)).toBeHidden();
    await distance.click();
    await expect(page.locator(`${REAR} ${BADGE}`)).toBeVisible();
    await expect(page.locator(`${REAR} ${BADGE}`)).toContainText("Distance behind");
});

test("a recording without an estimate shows nothing", async ({ page }) => {
    await mockDistance(page, []);
    const answered = page.waitForResponse(`**/api/assets/${ASSET_ID}/following-distance`);
    await open(page);
    await answered;
    await expect(page.locator(BADGE)).toHaveCount(0);
    await expect(page.locator(TOGGLE)).toBeHidden();
});

test("the video analysis shows vehicles and the estimate beside the plate outlines", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAnalysis(page);
    await open(page, "de/library");
    await seek(page, 1);
    const toggle = page.getByRole("button", { name: "Videoanalyse", exact: true });
    await expect(toggle).toHaveText("Videoanalyse");
    await expect(toggle.locator("span")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expectNoLine(page);
    await expect(page.locator(".analysis-box")).toHaveCount(0);
    await shot(page, "video-analysis-desktop-off");

    await toggle.click();
    await page.locator(PLATE_TOGGLE).click();
    await expectBothKinds(page);
    await expectLine(page, NEAR);
    await page.mouse.move(700, 100);
    await shot(page, "video-analysis-desktop");

    await page.locator("#player-export").click();
    await expect(page.locator("body")).toHaveClass(/export-mode/);
    await expect(page.locator(".analysis-box")).toHaveCount(0);
    await expectNoLine(page);
    await page.locator("#export-panel-close").click();
    await expectBothKinds(page);
    await expectLine(page, NEAR);

    await toggle.click();
    await expect(page.locator(".analysis-box")).toHaveCount(0);
    await expectNoLine(page);
});

test("an estimate that arrives after the toggle was switched on appears at once", async ({ page }) => {
    await mockAnalysis(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, async (route) => {
        await held;
        await route.fulfill({ json: { segments: SEGMENTS, vehicles: VEHICLES, facing: "front" } });
    });
    await page.route(`**/api/assets/${ASSET_ID}/video-analysis`, (route) =>
        route.fulfill({
            json: {
                videoId: ASSET_ID,
                fps: 30,
                width: 960,
                height: 540,
                frames: [0, 1, 2].map((t) => ({
                    t,
                    pedestrians: [{ id: "p1", box: [100, 300, 30, 80], confidence: 0.9 }],
                })),
            },
        }),
    );
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await expect(page.locator(".analysis-canvas")).toHaveAttribute("data-drawn", "pedestrians:1");
    await expect(page.locator(BADGE)).toHaveCount(0);
    release();
    await expectLine(page, NEAR);
});

test("the estimate has its own option, also without a full analysis", async ({ page }) => {
    const options = page.locator("#player-video-analysis-options");
    const option = (name: string) => page.locator(`#player-video-analysis-panel [data-option="${name}"]`);
    await mockAnalysis(page, []);
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await expectLine(page, NEAR);
    await options.click();
    await expect(page.locator("#player-video-analysis-panel [data-option]")).toHaveCount(2);
    await option("showVehicles").click();
    await expect(page.locator(VEHICLE)).toHaveCount(0);
    await expectLine(page, NEAR);
    await option("showVehicles").click();
    await option("showDistance").click();
    await expectNoLine(page);
    await expect(page.locator(VEHICLE)).toHaveCount(VEHICLES.length);

    await mockDistance(page, SEGMENTS);
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await options.click();
    await expect(option("showDistance"), "the choice survives a reload").toHaveAttribute("aria-checked", "false");
    await expectNoLine(page);
    await option("showDistance").click();
    await expectLine(page, NEAR);
});

test("vehicles alone offer the video analysis toggle", async ({ page }) => {
    await mockAnalysis(page, []);
    await open(page);
    const toggle = page.getByRole("button", { name: "Video analysis", exact: true });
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

    async function switchAnalysis(page: Page): Promise<void> {
        await page.locator("#player-overflow").tap();
        await page.locator("#player-overflow-menu").getByRole("button", { name: "Videoanalyse", exact: true }).tap();
        await expect(page.locator("#player-overflow-menu")).toBeHidden();
    }

    test("the estimate fits on the picture", async ({ page }) => {
        await mockDistance(page, SEGMENTS);
        await open(page, "de/library");
        await seek(page, 1);
        await expectNoLine(page);
        await switchAnalysis(page);
        await expect(page.locator(VALUE)).toHaveText("ca. 7 m");
        await expectLine(page, NEAR);
        await shot(page, "following-distance-phone");
        await page.locator("#player-overflow").tap();
        await page
            .locator("#player-overflow-menu")
            .getByRole("button", { name: "Optionen für die Videoanalyse" })
            .tap();
        const option = page.getByRole("checkbox", { name: "Abstand" });
        await option.tap();
        await expectNoLine(page);
        await option.tap();
        await page.keyboard.press("Escape");
        await expectLine(page, NEAR);
        await seek(page, 3);
        await expect(page.locator(BADGE)).toBeHidden();
    });

    test("the overflow menu switches the video analysis", async ({ page }) => {
        await mockAnalysis(page);
        await open(page, "de/library");
        await seek(page, 1);
        await expect(page.locator(TOGGLE)).toHaveAttribute("data-overflow-hidden", "true");
        await expect(page.locator(".analysis-box")).toHaveCount(0);
        await expect(page.locator(TOGGLE)).toHaveAttribute("aria-pressed", "false");
        await expectNoLine(page);
        await switchAnalysis(page);
        await page.locator("#player-overflow").tap();
        await page.locator("#player-overflow-menu").getByRole("button", { name: "Kennzeichen hervorheben" }).tap();
        await expectBothKinds(page);
        await expectLine(page, NEAR);
        await shot(page, "video-analysis-phone");

        await switchAnalysis(page);
        await expect(page.locator(".analysis-box")).toHaveCount(0);
        await expectNoLine(page);
    });
});
