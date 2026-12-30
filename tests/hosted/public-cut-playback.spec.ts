import type { Page } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|404)/] });

const SHARE_TOKEN = "cut-share";
const CUT = { durationSec: 3, trimStartSec: 1, trimEndSec: 2 };

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockPublicCut(page: Page): Promise<void> {
    await mockApi(page, false);
    await page.route("**/api/public/videos/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `/api/public/videos/${ASSET_ID}`) {
            return route.fulfill({
                json: {
                    video: {
                        id: ASSET_ID,
                        title: "Cut clip",
                        description: "Saved cut of a three-second file",
                        filename: "clip-no-gps.mp4",
                        durationSec: CUT.durationSec,
                        trimStartSec: CUT.trimStartSec,
                        trimEndSec: CUT.trimEndSec,
                        recordedAt: "2026-01-01T10:00:00.000Z",
                        hasPoster: false,
                        visibility: "public",
                    },
                },
            });
        }
        if (path === `/api/public/videos/${ASSET_ID}/content`) return fulfillVideo(route, CLIP);
        if (path === `/api/public/videos/${ASSET_ID}/plates`) {
            return route.fulfill({ json: { width: 640, height: 360, readings: [] } });
        }
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await page.route("**/api/public/shares/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `/api/public/shares/${SHARE_TOKEN}`) {
            return route.fulfill({
                json: {
                    share: {
                        allowDownload: true,
                        assets: [
                            {
                                id: ASSET_ID,
                                filename: "clip-no-gps.mp4",
                                contentType: "video/mp4",
                                durationSec: CUT.durationSec,
                                trimStartSec: CUT.trimStartSec,
                                trimEndSec: CUT.trimEndSec,
                            },
                        ],
                    },
                },
            });
        }
        if (path === `/api/public/shares/${SHARE_TOKEN}/assets/${ASSET_ID}`) return fulfillVideo(route, CLIP);
        if (path === `/api/public/shares/${SHARE_TOKEN}/assets/${ASSET_ID}/plates`) {
            return route.fulfill({ json: { width: 640, height: 360, readings: [] } });
        }
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
}

async function expectCutClock(page: Page): Promise<void> {
    const player = page.locator(".public-player-shell.has-cut-controls");
    await expect(player).toBeVisible();
    await expect(player.locator(".public-player-time")).toHaveText("0:00 / 0:01");
    await expect
        .poll(() =>
            page.evaluate(() => {
                const video = document.querySelector<HTMLVideoElement>(".public-player");
                return video && video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.currentTime : null;
            }),
        )
        .toBeGreaterThanOrEqual(0.95);
}

async function expectPlayerFits(page: Page): Promise<void> {
    const shell = page.locator(".public-player-shell");
    const bar = page.locator(".public-player-bar");
    await expect(shell).toBeVisible();
    await expect(bar).toBeVisible();
    const layout = await page.evaluate(() => {
        const player = document.querySelector(".public-player-shell");
        const controls = document.querySelector(".public-player-bar");
        const video = document.querySelector(".public-player");
        if (!(player instanceof HTMLElement) || !(controls instanceof HTMLElement) || !(video instanceof HTMLElement)) {
            return null;
        }
        const playerBox = player.getBoundingClientRect();
        const controlsBox = controls.getBoundingClientRect();
        const host = player.parentElement;
        const hostStyle = host ? getComputedStyle(host) : null;
        const hostInner =
            host && hostStyle
                ? host.clientWidth -
                  Number.parseFloat(hostStyle.paddingLeft) -
                  Number.parseFloat(hostStyle.paddingRight)
                : 0;
        return {
            playerWidth: playerBox.width,
            hostWidth: hostInner,
            playerHeight: playerBox.height,
            playerBottom: playerBox.bottom,
            controlsBottom: controlsBox.bottom,
            viewport: window.innerHeight,
            videoRatio:
                video instanceof HTMLVideoElement && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 0,
        };
    });
    expect(layout).not.toBeNull();
    expect(layout!.playerWidth).toBeGreaterThan(layout!.hostWidth - 8);
    expect(layout!.controlsBottom).toBeLessThanOrEqual(layout!.viewport + 1);
    expect(layout!.playerBottom).toBeLessThanOrEqual(layout!.viewport + 1);
    if (layout!.videoRatio > 0) {
        expect(layout!.playerHeight).toBeLessThanOrEqual(layout!.playerWidth / layout!.videoRatio + 4);
        expect(layout!.playerHeight).toBeGreaterThan(80);
    }
}

for (const path of [`v/${ASSET_ID}`, `s/${SHARE_TOKEN}`]) {
    test(`${path} plays only the saved cut`, async ({ page }) => {
        await mockPublicCut(page);
        await page.goto(`/en/${path}`);
        await waitForView(page);
        await expectCutClock(page);

        await page.evaluate(() => {
            const video = document.querySelector<HTMLVideoElement>(".public-player");
            if (video) video.currentTime = 0;
        });
        await expect
            .poll(() =>
                page.evaluate(() => document.querySelector<HTMLVideoElement>(".public-player")?.currentTime ?? 0),
            )
            .toBeGreaterThanOrEqual(0.95);

        await page.locator(".public-player-seek").fill("1000");
        await expect(page.locator(".public-player-time")).toHaveText("0:01 / 0:01");
        await expect
            .poll(() =>
                page.evaluate(() => document.querySelector<HTMLVideoElement>(".public-player")?.currentTime ?? 0),
            )
            .toBeLessThanOrEqual(2.05);
        await expect
            .poll(() =>
                page.evaluate(() => document.querySelector<HTMLVideoElement>(".public-player")?.currentTime ?? 0),
            )
            .toBeGreaterThanOrEqual(1.95);

        await page.evaluate(() => {
            const video = document.querySelector<HTMLVideoElement>(".public-player");
            if (video) video.currentTime = 2.6;
        });
        await expect
            .poll(() =>
                page.evaluate(() => document.querySelector<HTMLVideoElement>(".public-player")?.currentTime ?? 0),
            )
            .toBeLessThanOrEqual(2.05);
        await expect(page.locator(".public-player-time")).toHaveText("0:01 / 0:01");
    });
}

for (const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "portrait phone", width: 390, height: 844 },
    { name: "short landscape", width: 844, height: 390 },
    { name: "narrow phone", width: 320, height: 700 },
]) {
    test(`public player stays reachable on ${viewport.name}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await mockPublicCut(page);
        await page.goto(`/en/v/${ASSET_ID}`);
        await waitForView(page);
        await expectCutClock(page);
        await expectPlayerFits(page);
        await page.getByRole("button", { name: "Play" }).click();
        await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Full screen" })).toBeVisible();
    });

    test(`share player stays reachable on ${viewport.name}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await mockPublicCut(page);
        await page.goto(`/en/s/${SHARE_TOKEN}`);
        await waitForView(page);
        await expectCutClock(page);
        await expectPlayerFits(page);
        await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Full screen" })).toBeVisible();
    });
}
