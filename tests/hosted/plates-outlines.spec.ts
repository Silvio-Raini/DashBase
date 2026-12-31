import { statSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, pausePlayback, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback } from "./_api.js";
import {
    enableVideoAnalysis,
    openVideoAnalysisOptions,
    pointOnPlate,
    setPlateOutlines,
    waitForVideo,
} from "./_plates.js";

const REAR_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OPTIONS_WRAP = "#player-video-analysis-options-wrap";
const FRONT = '.video-tile[data-channel="front"]';
const REAR = '.video-tile[data-channel="rear"]';

interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

function reading(number: string, box: Box, startSec = 0, endSec = 3) {
    return { number, country: "DE", city: "Berlin", confidence: 0.9, startSec, endSec, box };
}

const LEFT = reading("B AB 1234", { x: 60, y: 140, w: 160, h: 50 });
const RIGHT = reading("M XY 987", { x: 400, y: 180, w: 160, h: 50 });
/** A plate speeding up to the right, sampled densely as the server stores it. */
function passingAt(t: number): Box {
    const w = 80 + 40 * t;
    return { x: 20 + 400 * t * t * t, y: 200, w, h: w / 3 };
}

const PASSING = {
    ...reading("B AB 1234", passingAt(0), 0, 1),
    boxHistory: Array.from({ length: 21 }, (_, i) => ({ t: i / 20, ...passingAt(i / 20) })),
};

const LATER = reading("K AB 12", { x: 240, y: 260, w: 160, h: 50 }, 2, 3);

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockPlates(page: Page, readings: ReturnType<typeof reading>[]): Promise<void> {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
        route.fulfill({ json: { width: 640, height: 360, readings } }),
    );
}

async function open(page: Page, lang = "en"): Promise<void> {
    await page.goto(`/${lang}/library?assets=${ASSET_ID}`);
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

/** Largest gap in CSS pixels between each outline and its plate on the displayed video. */
async function expectAligned(page: Page, tile: string, boxes: Box[]): Promise<void> {
    await expect
        .poll(() =>
            page.locator(tile).evaluate((host, expected) => {
                const video = host.querySelector<HTMLVideoElement>("video:not(.preload-slot)")!;
                const outlines = [...host.querySelectorAll(".plate-outline")].map((el) => el.getBoundingClientRect());
                if (outlines.length !== expected.length) return Number.POSITIVE_INFINITY;
                // The transformed rect of the element already includes zoom.
                const rect = video.getBoundingClientRect();
                const aspect = video.videoWidth / video.videoHeight;
                const w = Math.min(rect.width, rect.height * aspect);
                const h = w / aspect;
                const left = rect.left + (rect.width - w) / 2;
                const top = rect.top + (rect.height - h) / 2;
                return Math.max(
                    ...expected.flatMap((box, index) => {
                        const got = outlines[index]!;
                        return [
                            Math.abs(got.left - (left + (box.x / 640) * w)),
                            Math.abs(got.top - (top + (box.y / 360) * h)),
                            Math.abs(got.width - (box.w / 640) * w),
                            Math.abs(got.height - (box.h / 360) * h),
                        ];
                    }),
                );
            }, boxes),
        )
        .toBeLessThan(2);
}

test("the video analysis outlines every plate on screen and leaves hover working", async ({ page }) => {
    await mockPlates(page, [LEFT, RIGHT, LATER]);
    await open(page);
    await seek(page, 0.5);
    const outlines = page.locator(".plate-outline");
    await expect(page.locator("#player-plate-outlines")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Highlight plates" })).toHaveCount(0);
    await expect(page.locator("#player-video-analysis")).toBeVisible();
    await expect(outlines).toHaveCount(0);
    const expectHover = async (): Promise<void> => {
        const point = await pointOnPlate(page, "#player", RIGHT.box);
        await page.mouse.move(point.x, point.y);
        await expect(page.locator(".plate-callout:not([hidden])")).toContainText("M XY 987");
    };
    await expectHover();

    await page.locator("#player-video-analysis").click();
    await expectAligned(page, FRONT, [LEFT.box, RIGHT.box]);
    await expect(outlines.first()).toHaveCSS("outline-color", "rgb(245, 197, 24)");
    await expectHover();

    const panel = await openVideoAnalysisOptions(page);
    const option = panel.getByRole("checkbox", { name: "Highlight plates" });
    await expect(option).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    await seek(page, 2.5);
    await expectAligned(page, FRONT, [LEFT.box, RIGHT.box, LATER.box]);

    await setPlateOutlines(page, false);
    await expect(outlines).toHaveCount(0);
    await expectHover();
});

test("the plate option is kept with the analysis settings of the account", async ({ page }) => {
    const key = "everydashcam:player:videoAnalysis";
    // Saved before the plate option existed.
    let saved: Record<string, string> = { [key]: JSON.stringify({ showLanes: false, showDistance: false }) };
    await mockPlates(page, [LEFT, RIGHT]);
    await page.route("**/api/me/settings", (route) => {
        if (route.request().method() !== "PUT") return route.fulfill({ json: { document: saved } });
        saved = (route.request().postDataJSON() as { document: Record<string, string> }).document;
        return route.fulfill({ json: { ok: true } });
    });
    const outlines = page.locator(".plate-outline");
    await open(page);
    await enableVideoAnalysis(page);
    await expect(outlines).toHaveCount(2);

    await setPlateOutlines(page, false);
    await expect(outlines).toHaveCount(0);
    await expect
        .poll(() => JSON.parse(saved[key]!))
        .toMatchObject({ showPlates: false, showLanes: false, showDistance: false });

    // Another device starts without local settings.
    await page.evaluate((name) => localStorage.removeItem(name), key);
    await open(page);
    const panel = await openVideoAnalysisOptions(page);
    await expect(panel.getByRole("checkbox", { name: "Highlight plates" })).toHaveAttribute("aria-checked", "false");
    await expect(outlines).toHaveCount(0);
});

test("outline and hover move along the stored box history", async ({ page }) => {
    const moving = {
        ...LEFT,
        boxHistory: [
            { t: 0, ...LEFT.box },
            { t: 1, x: 230, y: 160, w: 160, h: 50 },
            { t: 2, ...RIGHT.box },
            { t: 3, ...RIGHT.box },
        ],
    };
    await mockPlates(page, [moving]);
    await open(page);
    await seek(page, 0.5);
    await enableVideoAnalysis(page);
    await expectAligned(page, FRONT, [{ x: 145, y: 150, w: 160, h: 50 }]);

    await seek(page, 2.5);
    await expectAligned(page, FRONT, [RIGHT.box]);
    const callout = page.locator(".plate-callout:not([hidden])");
    const now = await pointOnPlate(page, "#player", RIGHT.box);
    await page.mouse.move(now.x, now.y);
    await expect(callout).toContainText("B AB 1234");
    const before = await pointOnPlate(page, "#player", LEFT.box);
    await page.mouse.move(before.x, before.y);
    await expect(callout).toHaveCount(0);
});

test("the outline stays on a fast plate and leaves with it", async ({ page }) => {
    const jumping = {
        ...reading("M XY 987", LEFT.box, 1.5, 2),
        boxHistory: [
            { t: 1.5, x: 20, y: 60, w: 80, h: 24 },
            { t: 2, x: 460, y: 60, w: 140, h: 60 },
        ],
    };
    await mockPlates(page, [PASSING, jumping]);
    await open(page);
    await enableVideoAnalysis(page);
    const outlines = page.locator(".plate-outline");
    // The clip runs at 30 frames a second; the outline belongs to the frame shown.
    for (const t of [0.4, 0.7, 0.9]) {
        await seek(page, t + 0.025);
        await expectAligned(page, FRONT, [passingAt(t)]);
    }
    await seek(page, 1.2);
    await expect(outlines).toHaveCount(0);

    await seek(page, 1.5);
    await expectAligned(page, FRONT, [jumping.boxHistory[0]!]);
    await seek(page, 1.8);
    await expect(outlines).toHaveCount(0);
});

test("outlines follow zoom and full screen and stay out of the export preview", async ({ page }) => {
    await mockPlates(page, [LEFT, RIGHT]);
    await open(page);
    await enableVideoAnalysis(page);
    const boxes = [LEFT.box, RIGHT.box];
    await expectAligned(page, FRONT, boxes);

    const point = await pointOnPlate(page, "#player", LEFT.box);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -240);
    await expect(page.locator(FRONT)).toHaveClass(/zoomed/);
    await expectAligned(page, FRONT, boxes);

    await page.locator("#player-fullscreen").click();
    await expect(page.locator("#player-wrap")).toHaveClass(/player-expanded/);
    await expectAligned(page, FRONT, boxes);
    await page.locator("#player-fullscreen-exit").click();
    await expect(page.locator("#player-wrap")).not.toHaveClass(/player-expanded/);

    await page.locator("#player-export").click();
    await expect(page.locator("body")).toHaveClass(/export-mode/);
    await expect(page.locator(OPTIONS_WRAP)).toBeHidden();
    await expect(page.locator(".plate-outline")).toHaveCount(0);
    await page.locator("#export-panel-close").click();
    const panel = await openVideoAnalysisOptions(page);
    await expect(panel.getByRole("checkbox", { name: "Highlight plates" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expectAligned(page, FRONT, boxes);
});

test("each camera outlines its own plates", async ({ page }) => {
    await mockPlates(page, []);
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [{ id: ASSET_ID }, { id: REAR_ID }] } }),
    );
    await page.route(`**/api/assets/${REAR_ID}**`, (route) => {
        const path = new URL(route.request().url()).pathname.replace(`/api/assets/${REAR_ID}`, "");
        if (path === "/content") return fulfillVideo(route, CLIP);
        if (path === "/plates") return route.fulfill({ json: { width: 640, height: 360, readings: [RIGHT] } });
        if (path === "/gps") return route.fulfill({ json: { points: [] } });
        if (path !== "") return route.fulfill({ json: {} });
        return route.fulfill({
            json: {
                asset: {
                    id: REAR_ID,
                    filename: "rear.mp4",
                    contentType: "video/mp4",
                    byteSize: statSync(CLIP).size,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "approved",
                    hasPoster: false,
                    hasGps: false,
                    durationSec: 3,
                    recordedAt: "2026-01-01T10:00:00.000Z",
                    channel: "rear",
                    overlay: {},
                },
            },
        });
    });
    await open(page);
    await waitForVideo(page, "#player-rear");
    await enableVideoAnalysis(page);
    await expectAligned(page, REAR, [RIGHT.box]);
    await expect(page.locator(`${FRONT} .plate-outline`)).toHaveCount(0);
});

test("a video without located plates offers no toggle", async ({ page }) => {
    await mockPlates(page, [reading("B AB 1234", { x: 0, y: 0, w: 0, h: 0 })]);
    await open(page);
    await expect(page.locator(`${FRONT} .plate-outlines`)).toBeAttached();
    await expect(page.locator("#player-video-analysis")).toBeHidden();
    await expect(page.locator(OPTIONS_WRAP)).toBeHidden();
    await expect(page.locator("#player-plate-outlines")).toHaveCount(0);
});

test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("the overflow menu switches outlines on a phone and a tap still opens the plate", async ({ page }) => {
        await mockPlates(page, [LEFT, RIGHT]);
        await open(page, "de");
        await expect(page.locator("#player-plate-outlines")).toHaveCount(0);
        await expect(page.locator("#player-video-analysis")).toHaveAttribute("data-overflow-hidden", "true");
        const more = page.locator("#player-overflow");
        const menu = page.locator("#player-overflow-menu");
        await more.tap();
        await expect(menu.getByRole("button", { name: "Kennzeichen hervorheben" })).toHaveCount(0);
        await menu.getByRole("button", { name: "Videoanalyse", exact: true }).tap();
        await expectAligned(page, FRONT, [LEFT.box, RIGHT.box]);
        await expect(page.locator(OPTIONS_WRAP), "the options fold into the overflow menu on a phone").toHaveAttribute(
            "data-overflow-hidden",
            "true",
        );
        await more.tap();
        await menu.getByRole("button", { name: "Optionen für die Videoanalyse" }).tap();
        const option = page.locator("#player-video-analysis-panel").getByRole("checkbox", {
            name: "Kennzeichen hervorheben",
        });
        await expect(option).toHaveAttribute("aria-checked", "true");
        await option.tap();
        await expect(option).toHaveAttribute("aria-checked", "false");
        await expect(page.locator(".plate-outline")).toHaveCount(0);
        await option.tap();
        await expect(option).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("Escape");
        await expect(page.locator("#player-video-analysis-panel")).toBeHidden();
        await expectAligned(page, FRONT, [LEFT.box, RIGHT.box]);
        const point = await pointOnPlate(page, "#player", LEFT.box);
        await page.touchscreen.tap(point.x, point.y);
        await expect(page.locator(".plate-callout:not([hidden])")).toContainText("B AB 1234");
    });

    test("the outline stays on a fast plate on a phone", async ({ page }) => {
        await mockPlates(page, [PASSING]);
        await open(page, "de");
        await enableVideoAnalysis(page, "de");
        await seek(page, 0.725);
        await expectAligned(page, FRONT, [passingAt(0.7)]);
        await seek(page, 1.2);
        await expect(page.locator(".plate-outline")).toHaveCount(0);
    });
});
