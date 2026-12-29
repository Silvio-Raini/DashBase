import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("the library shows and plays only the saved cut", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        overlay: { trimStartSec: 1, trimEndSec: 2 },
    });
    await page.goto("/en/#/library");
    await waitForView(page);

    const card = page.locator("#dashbase-platform .media-thumb");
    await expect(card.locator(".media-duration")).toHaveText("0:01");

    await card.click();
    await expect(page.locator("#dashbase-library-detail")).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { state, dom } = window.__everydashcam;
                const video = dom.player;
                return (
                    state.active !== null &&
                    video.currentSrc.includes("/api/assets/") &&
                    video.readyState >= HTMLMediaElement.HAVE_METADATA &&
                    video.currentTime >= 0.95
                );
            }),
        )
        .toBe(true);
    await expect(page.locator("#player-total")).toHaveText("0:01");

    await page.evaluate(() => {
        window.__everydashcam.dom.player.currentTime = 0;
    });
    await expect
        .poll(() => page.evaluate(() => window.__everydashcam.dom.player.currentTime))
        .toBeGreaterThanOrEqual(0.95);

    await page.evaluate(() => {
        const video = window.__everydashcam.dom.player;
        video.currentTime = 2.6;
    });
    await expect
        .poll(() => page.evaluate(() => window.__everydashcam.dom.player.currentTime))
        .toBeLessThanOrEqual(2.05);
});
