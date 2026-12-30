import { expect } from "@playwright/test";
import { loadTrip, pausePlayback, presetLocalStorage, SAMPLE_NOGPS } from "../e2e/_fixtures.js";
import { openPortable, test } from "./_fixtures.js";

test("a file URL has no video analysis toggle", async ({ page }, info) => {
    await presetLocalStorage(page);
    await openPortable(page, info.outputPath("plate-outlines"));
    await loadTrip(page, SAMPLE_NOGPS);
    await pausePlayback(page);
    await expect(page.locator("#player-bar-secondary")).toBeVisible();
    await expect(page.locator("#player-video-analysis, .analysis-layer")).toHaveCount(0);
});
