import { expect } from "@playwright/test";
import { loadTrip, pausePlayback, presetLocalStorage, SAMPLE_NOGPS } from "../e2e/_fixtures.js";
import { openPortable, test } from "./_fixtures.js";

test("a file URL has no plate outline or video analysis toggle", async ({ page }, info) => {
    await presetLocalStorage(page);
    await openPortable(page, info.outputPath("plate-outlines"));
    await loadTrip(page, SAMPLE_NOGPS);
    await pausePlayback(page);
    await expect(page.locator("#player-bar-secondary")).toBeVisible();
    await expect(
        page.locator(
            "#player-plate-outlines, .plate-outlines, #player-video-analysis, #player-video-analysis-options, .analysis-layer",
        ),
    ).toHaveCount(0);
});
