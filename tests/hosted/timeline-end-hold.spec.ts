import type { Page } from "@playwright/test";
import { DESKTOP, pausePlayback, presetLocalStorage, test } from "../e2e/_fixtures.js";
import {
    CLIP_SEC,
    expectTimelineEnd,
    LONG_TAIL_OFFSETS,
    SHORT_TAIL_OFFSETS,
    speedAt,
} from "../e2e/_timeline-end-hold.js";
import { ASSET_ID, CLIP, type MockClipOptions, mockApi, waitForCloudPlayback } from "./_api.js";
import { waitForVideo } from "./_plates.js";

test.use({
    viewport: DESKTOP,
    viewerMap: "route-only",
    reducedMotion: "reduce",
    tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/],
});

async function open(page: Page, offsets: readonly number[], overlay: MockClipOptions["overlay"] = {}) {
    await presetLocalStorage(page);
    const gpsPoints = offsets.map((t, index) => ({
        lat: 50 + t * 0.0001,
        lon: 10,
        t,
        speedMps: speedAt(t),
        bearingDeg: 10,
        accelXg: 0.1 + index * 0.05,
        accelYg: 0,
        accelZg: 0,
    }));
    await mockApi(page, true, true, CLIP, { durationSec: CLIP_SEC, gpsPoints, overlay });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await waitForVideo(page, "#player");
    await pausePlayback(page);
}

test("cloud player holds the last values over a short tail", async ({ page }) => {
    await open(page, SHORT_TAIL_OFFSETS);
    await expectTimelineEnd(page, SHORT_TAIL_OFFSETS, { isHeld: true });
});

test("cloud player keeps a longer tail empty", async ({ page }) => {
    await open(page, LONG_TAIL_OFFSETS);
    await expectTimelineEnd(page, LONG_TAIL_OFFSETS, { isHeld: false });
});

test("cloud player holds the last values to the end of a saved cut", async ({ page }) => {
    await open(page, [0, 0.5, 1, 1.5], { trimStartSec: 0.5, trimEndSec: 2.5 });
    await expectTimelineEnd(page, [0, 0.5, 1], { isHeld: true, duration: 2, mediaOffset: 0.5 });
});
