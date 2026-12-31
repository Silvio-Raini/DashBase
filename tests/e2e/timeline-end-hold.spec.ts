import { DESKTOP, gotoApp, presetLocalStorage, test } from "./_fixtures.js";
import { checkTimelineEndHold } from "./_timeline-end-hold.js";

test.use({ viewport: DESKTOP, viewerMap: "route-only", reducedMotion: "reduce" });

test("timeline holds the last values over a short tail before the video end", async ({ page }, info) => {
    await presetLocalStorage(page);
    await gotoApp(page);
    await checkTimelineEndHold(page, info.outputPath("card"), true);
});

test("timeline keeps a longer tail before the video end empty", async ({ page }, info) => {
    await presetLocalStorage(page);
    await gotoApp(page);
    await checkTimelineEndHold(page, info.outputPath("card"), false);
});
