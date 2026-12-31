import { DESKTOP, presetLocalStorage } from "../e2e/_fixtures.js";
import { checkTimelineEndHold } from "../e2e/_timeline-end-hold.js";
import { openPortable, test } from "./_fixtures.js";

test.use({ viewport: DESKTOP, reducedMotion: "reduce" });

test("timeline holds the last values over a short tail on a file origin", async ({ page }, info) => {
    await presetLocalStorage(page);
    await page.addInitScript(() => {
        window.addEventListener("dc:ready", () => window.__everydashcam.setMapProvider("route-only"), {
            once: true,
        });
    });
    await openPortable(page, info.outputPath("viewer"));
    await checkTimelineEndHold(page, info.outputPath("card"), true);
});
