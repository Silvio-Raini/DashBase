import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, pausePlayback, presetLocalStorage, shot, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, type MockClipOptions, mockApi, waitForCloudPlayback } from "./_api.js";
import { waitForVideo } from "./_plates.js";

const VIDEO = path.join(CLIP, "../../following-distance/vehicle-ahead.mp4");
const ROUTE = `**/api/assets/${ASSET_ID}/video-analysis`;
const TOGGLE = "#player-video-analysis";
const OPTIONS = "#player-video-analysis-options";
const PANEL = "#player-video-analysis-panel";
const CANVAS = ".analysis-canvas";

const ALL = "pedestrians:1 cyclists:1 vehicles:2 trafficSigns:1 trafficLights:1 lanes:2";
const CAR = [0x58, 0x56, 0xd6];

/** Everything for three seconds, then only the car. The car moves right at 40 px/s. */
function analysis() {
    const frames = Array.from({ length: 12 }, (_, i) => {
        const t = i / 2;
        const car = { id: "v1", type: "car", box: [300 + t * 40, 300, 120, 90], confidence: 0.9 };
        if (t >= 3) return { t, vehicles: [car] };
        return {
            t,
            pedestrians: [{ id: "p1", box: [80, 300, 30, 80], confidence: 0.9 }],
            cyclists: [{ id: "c1", box: [160, 300, 50, 80], confidence: 0.9 }],
            vehicles: [car, { id: "v2", type: "van", box: [600, 300, 120, 100], confidence: 0.9 }],
            trafficSigns: [{ id: "s1", box: [800, 150, 40, 40], label: "speed_50", confidence: 0.9 }],
            trafficLights: [{ id: "t1", box: [700, 100, 20, 50], state: "green", confidence: 0.9 }],
            lanes: [
                {
                    id: "l1",
                    direction: "same",
                    style: "dashed",
                    points: [
                        [700, 530],
                        [520, 420],
                    ],
                },
                {
                    id: "l2",
                    direction: "opposite",
                    style: "solid",
                    points: [
                        [100, 530],
                        [400, 420],
                    ],
                },
            ],
        };
    });
    return { videoId: ASSET_ID, fps: 30, width: 960, height: 540, frames };
}

async function mockAnalysis(page: Page, options: MockClipOptions = {}): Promise<void> {
    await mockApi(page, true, true, VIDEO, { durationSec: 6, ...options });
    await page.route(ROUTE, (route) => route.fulfill({ json: analysis() }));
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

/** Leftmost pixel of `color` on the canvas, in pixels of the 960-wide analysis frame. */
function leftEdgeOf(page: Page, color: number[]): Promise<number | null> {
    return page.locator(CANVAS).evaluate((canvas: HTMLCanvasElement, [r, g, b]) => {
        const { data, width, height } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        const shownW = Math.min(width, (height * 16) / 9);
        let left = Number.POSITIVE_INFINITY;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3]! < 200) continue;
            if (Math.abs(data[i]! - r!) + Math.abs(data[i + 1]! - g!) + Math.abs(data[i + 2]! - b!) > 12) continue;
            left = Math.min(left, (i / 4) % width);
        }
        return Number.isFinite(left) ? Math.round(((left - (width - shownW) / 2) / shownW) * 960) : null;
    }, color);
}

function paintedPixels(page: Page): Promise<number> {
    return page.locator(CANVAS).evaluate((canvas: HTMLCanvasElement) => {
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        let count = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) count += 1;
        return count;
    });
}

/** Opacity of the canvas at a point of the 960 by 540 analysis frame. */
function alphaAt(page: Page, selector: string, x: number, y: number): Promise<number> {
    return page.locator(selector).evaluate(
        (canvas: HTMLCanvasElement, [fx, fy]) => {
            const { width, height } = canvas;
            const scale = Math.min(width / 960, height / 540);
            const cx = Math.round((width - 960 * scale) / 2 + fx! * scale);
            const cy = Math.round((height - 540 * scale) / 2 + fy! * scale);
            return canvas.getContext("2d")!.getImageData(cx, cy, 1, 1).data[3]!;
        },
        [x, y],
    );
}

/** RGBA of the canvas at a point of the 960 by 540 analysis frame. */
function colorAt(page: Page, selector: string, x: number, y: number): Promise<number[]> {
    return page.locator(selector).evaluate(
        (canvas: HTMLCanvasElement, [fx, fy]) => {
            const { width, height } = canvas;
            const scale = Math.min(width / 960, height / 540);
            const cx = Math.round((width - 960 * scale) / 2 + fx! * scale);
            const cy = Math.round((height - 540 * scale) / 2 + fy! * scale);
            return [...canvas.getContext("2d")!.getImageData(cx, cy, 1, 1).data];
        },
        [x, y],
    );
}

async function expectCarAt(page: Page, time: number): Promise<void> {
    await expect
        .poll(async () => Math.abs(((await leftEdgeOf(page, CAR)) ?? -1000) - (300 + time * 40)))
        .toBeLessThan(6);
}

const option = (page: Page, name: string) => page.locator(`${PANEL} [data-option="${name}"]`);

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("the overlay is off at first and follows the playback time", async ({ page }) => {
    await mockAnalysis(page);
    await open(page);
    await seek(page, 1);
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(OPTIONS)).toBeHidden();
    expect(await paintedPixels(page)).toBe(0);

    await page.locator(TOGGLE).click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL);
    await page.locator(OPTIONS).click();
    await expect(option(page, "showVehicles")).toBeVisible();
    await expect(option(page, "showPlates"), "no plate option without plates").toHaveCount(0);
    await page.keyboard.press("Escape");
    await expectCarAt(page, 1);
    await seek(page, 1.25);
    await expectCarAt(page, 1.25);
    await seek(page, 4);
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", "vehicles:1");
    await expectCarAt(page, 4);

    await seek(page, 2.2);
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL);
    await page.locator("#player-play").click();
    await expect(page.locator(CANVAS), "playback runs past the third second").toHaveAttribute(
        "data-drawn",
        "vehicles:1",
    );

    await page.locator(TOGGLE).click();
    await expect(page.locator(CANVAS)).not.toHaveAttribute("data-drawn");
    expect(await paintedPixels(page)).toBe(0);
    await expect(page.locator(OPTIONS)).toBeHidden();
});

test("each category and vehicle type switches off on its own", async ({ page }) => {
    await mockAnalysis(page);
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await page.locator(OPTIONS).click();
    await expect(page.getByRole("dialog", { name: "Video analysis options" })).toBeVisible();

    await option(page, "vehicle-van").click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL.replace("vehicles:2", "vehicles:1"));
    await option(page, "vehicle-van").click();

    const toggles = [
        "showPedestrians",
        "showCyclists",
        "showVehicles",
        "showTrafficSigns",
        "showTrafficLights",
        "showLanes",
    ];
    const left = ALL.split(" ");
    for (const name of toggles) {
        await option(page, name).click();
        await expect(option(page, name)).toHaveAttribute("aria-checked", "false");
        left.shift();
        await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", left.join(" "));
    }
    expect(await paintedPixels(page)).toBe(0);

    await page.keyboard.press("Escape");
    await expect(page.locator(PANEL)).toBeHidden();
    await expect(page.locator(OPTIONS)).toBeFocused();

    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await expect(page.locator(CANVAS), "the choice survives a reload").toHaveAttribute("data-drawn", "");
});

test("solid lines, turn signals and lane change paths each switch off on their own", async ({ page }) => {
    const frames = Array.from({ length: 12 }, (_, i) => {
        const t = i / 2;
        const x = 300 + t * 40;
        return {
            t,
            solidLines: [
                {
                    id: "sl1",
                    points: [
                        [150, 520],
                        [400, 400],
                    ],
                    status: t < 3 ? "violation" : "warning",
                    ...(t < 3 ? { crossingBox: [200, 450, 100, 50] } : {}),
                },
            ],
            turnSignals: [
                {
                    id: "ts1",
                    vehicleId: "v1",
                    vehicleBox: [x, 250, 160, 120],
                    blinkerBox: [x + 130, 300, 30, 24],
                    direction: "right",
                    isActive: true,
                    confidence: 0.9,
                    durationSec: 6,
                    laneChange: {
                        targetLaneDirection: "right",
                        pathPoints: [
                            [x + 80, 370],
                            [x + 200, 330],
                            [x + 300, 300],
                        ],
                        targetZone: [
                            [x + 250, 280],
                            [x + 350, 280],
                            [x + 350, 340],
                        ],
                    },
                },
            ],
        };
    });
    await mockApi(page, true, true, VIDEO, { durationSec: 6 });
    await page.route(ROUTE, (route) =>
        route.fulfill({ json: { videoId: ASSET_ID, fps: 30, width: 960, height: 540, frames } }),
    );
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    const canvas = page.locator(CANVAS);
    await expect(canvas).toHaveAttribute("data-drawn", "solidLines:1 turnSignals:1 laneChanges:1");
    const [red, yellow, orange, turquoise] = [
        [0xff, 0x3b, 0x30],
        [0xff, 0xcc, 0x00],
        [0xff, 0x95, 0x00],
        [0x00, 0xc7, 0xbe],
    ];
    expect(await leftEdgeOf(page, red)).not.toBeNull();
    expect(await leftEdgeOf(page, turquoise)).not.toBeNull();
    await seek(page, 4.25);
    await expect.poll(() => leftEdgeOf(page, yellow)).not.toBeNull();
    // The label below the vehicle may reach further left than the lamp.
    const lampAt = (await leftEdgeOf(page, orange))!;
    await seek(page, 5.25);
    await expect.poll(async () => Math.abs((await leftEdgeOf(page, orange))! - lampAt - 40)).toBeLessThan(4);

    await page.locator(OPTIONS).click();
    await option(page, "showTurnSignals").click();
    await expect(canvas).toHaveAttribute("data-drawn", "solidLines:1 laneChanges:1");
    expect(await leftEdgeOf(page, orange)).toBeNull();
    await option(page, "showSolidLineAlerts").click();
    await expect(canvas).toHaveAttribute("data-drawn", "laneChanges:1");
    expect(await leftEdgeOf(page, yellow)).toBeNull();
    await option(page, "showLaneChangePaths").click();
    await expect(canvas).toHaveAttribute("data-drawn", "");
    expect(await paintedPixels(page)).toBe(0);
});

test("the drivable area switches off apart from the lanes, also in the export", async ({ page }) => {
    const frames = Array.from({ length: 12 }, (_, i) => ({
        t: i / 2,
        lanes: [
            {
                id: "l1",
                direction: "same",
                style: "solid",
                points: [
                    [300, 530],
                    [440, 330],
                ],
            },
            {
                id: "l2",
                direction: "same",
                style: "solid",
                points: [
                    [660, 530],
                    [520, 330],
                ],
            },
        ],
        drivableArea: [
            [20, 530],
            [400, 320],
            [560, 320],
            [940, 530],
        ],
        solidLines: [
            {
                id: "sl1",
                points: [
                    [150, 300],
                    [300, 280],
                ],
                status: "normal",
            },
        ],
    }));
    await mockApi(page, true, true, VIDEO, { durationSec: 6 });
    await page.route(ROUTE, (route) =>
        route.fulfill({ json: { videoId: ASSET_ID, fps: 30, width: 960, height: 540, frames } }),
    );
    const canvas = page.locator(CANVAS);
    const area = option(page, "showDrivableArea");
    const outside = (selector: string) => alphaAt(page, selector, 180, 480);
    const ownLane = (selector: string) => alphaAt(page, selector, 480, 480);
    const everything = "lanes:2 drivableArea:1 solidLines:1";
    const withoutArea = "lanes:2 solidLines:1";

    await open(page);
    await seek(page, 1.25);
    await page.locator(TOGGLE).click();
    await expect(canvas).toHaveAttribute("data-drawn", everything);
    expect(await outside(CANVAS)).toBeGreaterThan(0);

    await page.locator(OPTIONS).click();
    await expect(page.getByRole("checkbox", { name: "Drivable area" })).toBeChecked();
    await area.click();
    await expect(area).toHaveAttribute("aria-checked", "false");
    await expect(canvas).toHaveAttribute("data-drawn", withoutArea);
    expect(await outside(CANVAS), "nothing of the wide area").toBe(0);
    expect(await ownLane(CANVAS), "the fill of the own lane stays").toBeGreaterThan(0);
    await expect(option(page, "showLanes")).toHaveAttribute("aria-checked", "true");
    await expect(option(page, "showSolidLineAlerts")).toHaveAttribute("aria-checked", "true");

    await area.click();
    await option(page, "showLanes").click();
    await expect(canvas).toHaveAttribute("data-drawn", "drivableArea:1 solidLines:1");
    expect(await outside(CANVAS)).toBeGreaterThan(0);
    await option(page, "showLanes").click();
    await area.click();
    await page.keyboard.press("Escape");

    const preview = ".analysis-preview-canvas";
    const previewExport = async () => {
        await page.locator("#player-download").click();
        await page.locator('#export-panel-download-mode button[data-mode="custom"]').click();
        await page.locator("#export-panel-analysis").check();
    };
    await previewExport();
    await expect.poll(() => ownLane(preview)).toBeGreaterThan(0);
    expect(await outside(preview), "the export preview follows the toggle").toBe(0);

    await open(page, "de/library");
    await seek(page, 1.25);
    await page.locator(TOGGLE).click();
    await expect(canvas, "the choice survives a reload").toHaveAttribute("data-drawn", withoutArea);
    await page.locator(OPTIONS).click();
    await page.getByRole("checkbox", { name: "Fahrbahnfläche" }).click();
    await expect(canvas).toHaveAttribute("data-drawn", everything);
    await page.keyboard.press("Escape");
    await previewExport();
    await expect.poll(() => outside(preview)).toBeGreaterThan(0);
});

test("an opposite lane is filled in the oncoming color", async ({ page }) => {
    const frames = Array.from({ length: 12 }, (_, i) => ({
        t: i / 2,
        lanes: [
            {
                id: "l0",
                direction: "opposite",
                style: "solid",
                points: [
                    [80, 530],
                    [360, 330],
                ],
            },
            {
                id: "l1",
                direction: "same",
                style: "solid",
                points: [
                    [300, 530],
                    [440, 330],
                ],
            },
            {
                id: "l2",
                direction: "same",
                style: "solid",
                points: [
                    [660, 530],
                    [520, 330],
                ],
            },
        ],
        drivableArea: [
            [20, 530],
            [400, 320],
            [560, 320],
            [940, 530],
        ],
    }));
    await mockApi(page, true, true, VIDEO, { durationSec: 6 });
    await page.route(ROUTE, (route) =>
        route.fulfill({ json: { videoId: ASSET_ID, fps: 30, width: 960, height: 540, frames } }),
    );
    const canvas = page.locator(CANVAS);
    const opposite = () => colorAt(page, CANVAS, 240, 480);
    const own = () => colorAt(page, CANVAS, 480, 480);
    const rest = () => colorAt(page, CANVAS, 800, 500);

    await open(page);
    await seek(page, 1.25);
    await page.locator(TOGGLE).click();
    await expect(canvas).toHaveAttribute("data-drawn", "lanes:3 drivableArea:1");

    const oppositePx = await opposite();
    const ownPx = await own();
    const restPx = await rest();
    expect(oppositePx[3], "the opposite lane is painted").toBeGreaterThan(0);
    expect(oppositePx[2]! + oppositePx[0]!, "oncoming color, not green").toBeGreaterThan(oppositePx[1]! * 2);
    expect(ownPx[1]!, "the own lane stays green").toBeGreaterThan(ownPx[0]!);
    expect(restPx[1]!, "the rest of the road stays green").toBeGreaterThan(restPx[0]!);

    await page.locator(OPTIONS).click();
    await option(page, "showDrivableArea").click();
    await expect(canvas).toHaveAttribute("data-drawn", "lanes:3");
    expect((await opposite())[3], "the opposite fill stays with the lanes").toBeGreaterThan(0);
    expect(await alphaAt(page, CANVAS, 800, 500), "the wide area is gone").toBe(0);

    await option(page, "showDrivableArea").click();
    await option(page, "showLanes").click();
    await expect(canvas).toHaveAttribute("data-drawn", "drivableArea:1");
    const roadOnly = await opposite();
    expect(roadOnly[3], "the road remains without lanes").toBeGreaterThan(0);
    expect(roadOnly[1]!, "without lanes the opposite lane is green again").toBeGreaterThan(roadOnly[0]!);
});

test("a chosen color replaces the default until colors are reset", async ({ page }) => {
    await mockAnalysis(page);
    await open(page);
    await seek(page, 4);
    await page.locator(TOGGLE).click();
    await page.locator(OPTIONS).click();
    const input = page.getByLabel("Color: Cars");
    await expect(input).toHaveValue("#5856d6");
    await input.fill("#00ff00");
    await expect.poll(() => leftEdgeOf(page, [0, 255, 0])).not.toBeNull();
    expect(await leftEdgeOf(page, CAR)).toBeNull();
    await page.getByRole("button", { name: "Reset colors" }).click();
    await expectCarAt(page, 4);
    await expect(page.getByRole("button", { name: "Reset colors" })).toBeHidden();
    await expect(input).toHaveValue("#5856d6");
});

test("plates stay an option of the analysis, which replaces the distance boxes", async ({ page }) => {
    await mockAnalysis(page);
    await page.route(`**/api/assets/${ASSET_ID}/following-distance`, (route) =>
        route.fulfill({
            json: {
                segments: [Array.from({ length: 12 }, (_, i) => ({ t: i / 2, meters: 12, x: 0.45, y: 0.6 }))],
                vehicles: [{ kind: "car", samples: Array.from({ length: 12 }, (_, i) => [i / 2, 0.4, 0.5, 0.1, 0.1]) }],
            },
        }),
    );
    await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
        route.fulfill({
            json: {
                width: 960,
                height: 540,
                readings: [
                    {
                        number: "B AB 1234",
                        country: "DE",
                        city: "Berlin",
                        confidence: 0.9,
                        startSec: 0,
                        endSec: 6,
                        box: { x: 380, y: 360, w: 30, h: 12 },
                    },
                ],
            },
        }),
    );
    await open(page);
    await seek(page, 1);
    await page.locator(TOGGLE).click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL);
    const outline = page.locator(".plate-outline");
    await expect(outline).toHaveCount(1);
    await expect(page.locator(".analysis-box")).toHaveCount(0);
    const z = (selector: string) =>
        page
            .locator(`.video-tile[data-channel="front"] ${selector}`)
            .evaluate((node) => Number(getComputedStyle(node).zIndex));
    expect(await z(".following-distance")).toBeGreaterThan(await z('[data-analysis="scene"]'));
    expect(await z(".plate-outlines")).toBeGreaterThan(await z(".following-distance"));

    const line = page.locator(".following-distance");
    await expect(line).toBeVisible();

    await page.locator(OPTIONS).click();
    await option(page, "showDistance").click();
    await expect(line).toBeHidden();
    await expect(page.locator(CANVAS), "vehicles stay without the line").toHaveAttribute("data-drawn", ALL);
    await option(page, "showDistance").click();
    await expect(line).toBeVisible();

    await option(page, "showPlates").click();
    await expect(outline).toHaveCount(0);
    await expect(line, "the line stays without plates").toBeVisible();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL);
    await option(page, "showPlates").click();
    await expect(outline).toHaveCount(1);

    await option(page, "vehicle-car").click();
    await option(page, "vehicle-van").click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL.replace("vehicles:2 ", ""));
    await expect(line, "the line ignores the vehicle types").toBeVisible();
    await option(page, "showVehicles").click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL.replace("vehicles:2 ", ""));
    await expect(page.locator(".analysis-box"), "no fallback boxes").toHaveCount(0);
    await expect(line).toBeVisible();
    await expect(option(page, "showDistance")).toHaveAttribute("aria-checked", "true");
    await expect(outline, "plates ignore the vehicle filters").toHaveCount(1);

    await page.locator(TOGGLE).click();
    await expect(page.locator(CANVAS)).not.toHaveAttribute("data-drawn");
    await expect(page.locator(".plate-outline")).toHaveCount(0);
    await page.locator(TOGGLE).click();
    await expect(page.locator(".plate-outline")).toHaveCount(1);
});

test("the overlay follows the saved cut and leaves the export preview", async ({ page }) => {
    await mockAnalysis(page, { overlay: { trimStartSec: 4, trimEndSec: 6 } });
    await open(page);
    await page.locator(TOGGLE).click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", "vehicles:1");
    await page.locator("#player-export").click();
    await expect(page.locator("body")).toHaveClass(/export-mode/);
    await expect(page.locator(CANVAS)).not.toHaveAttribute("data-drawn");
    await page.locator("#export-panel-close").click();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", "vehicles:1");
});

test.describe("when the analysis cannot be loaded", () => {
    test.use({ tolerateConsole: [/Failed to load resource|video analysis unavailable/] });

    test("playback goes on without it", async ({ page }) => {
        await mockApi(page, true, true, VIDEO, { durationSec: 6 });
        await page.route(ROUTE, (route) => route.fulfill({ status: 500, json: { error: "server_error" } }));
        await open(page);
        await seek(page, 1);
        await page.locator("#player-play").click();
        await expect
            .poll(() => page.locator("#player").evaluate((video: HTMLVideoElement) => video.currentTime))
            .toBeGreaterThan(1.5);
        await expect(page.locator(TOGGLE)).toBeHidden();
    });

    test("plates still offer the video analysis", async ({ page }) => {
        await mockApi(page, true, true, VIDEO, { durationSec: 6 });
        await page.route(ROUTE, (route) => route.fulfill({ status: 500, json: { error: "server_error" } }));
        await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
            route.fulfill({
                json: {
                    width: 960,
                    height: 540,
                    readings: [
                        {
                            number: "B AB 1234",
                            country: "DE",
                            city: "Berlin",
                            confidence: 0.9,
                            startSec: 0,
                            endSec: 6,
                            box: { x: 380, y: 360, w: 30, h: 12 },
                        },
                    ],
                },
            }),
        );
        await open(page);
        await seek(page, 1);
        await expect(page.locator(TOGGLE)).toBeVisible();
        await page.locator(TOGGLE).click();
        await expect(page.locator(".plate-outline")).toHaveCount(1);
        await page.locator(TOGGLE).click();
        await expect(page.locator(".plate-outline")).toHaveCount(0);
    });
});

test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("the overflow menu opens the options", async ({ page }) => {
        await mockAnalysis(page);
        await open(page, "de/library");
        await seek(page, 1);
        const more = page.locator("#player-overflow");
        const menu = page.locator("#player-overflow-menu");
        await expect(page.locator(TOGGLE)).toHaveAttribute("data-overflow-hidden", "true");
        await more.tap();
        await menu.getByRole("button", { name: "Videoanalyse" }).tap();
        await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL);

        await expect(page.locator("#player-video-analysis-options-wrap")).toHaveAttribute(
            "data-overflow-hidden",
            "true",
        );
        await more.tap();
        await menu.getByRole("button", { name: "Optionen für die Videoanalyse" }).tap();
        const panel = page.locator(PANEL);
        await expect(panel).toBeVisible();
        await page.locator(".layout").evaluate((layout) => {
            layout.scrollTop = 120;
        });
        await expect
            .poll(() =>
                panel.evaluate((el) => {
                    const { left, top, right, bottom } = el.getBoundingClientRect();
                    return [top + 4, bottom - 4].every((y) =>
                        el.contains(document.elementFromPoint((left + right) / 2, y)),
                    );
                }),
            )
            .toBe(true);
        const box = (await panel.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
        await shot(page, "video-analysis-options-phone");

        await option(page, "showPedestrians").tap();
        await expect(page.locator(CANVAS)).toHaveAttribute("data-drawn", ALL.replace("pedestrians:1 ", ""));
        await option(page, "showLanes").tap();
        await expect(page.locator(CANVAS)).toHaveAttribute(
            "data-drawn",
            "cyclists:1 vehicles:2 trafficSigns:1 trafficLights:1",
        );
        await option(page, "showDrivableArea").tap();
        await expect(option(page, "showDrivableArea")).toHaveAttribute("aria-checked", "false");
    });
});
