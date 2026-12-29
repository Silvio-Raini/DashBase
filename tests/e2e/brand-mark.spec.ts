import { expect, gotoApp, loadTrip, openExport, presetLocalStorage, test } from "./_fixtures.js";

test.use({ viewerMap: "route-only" });

test("topbar shows the DashBase mark", async ({ page }) => {
    await presetLocalStorage(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoApp(page);
    const mark = page.locator(".topbar .dc-mark");
    await expect(mark).toHaveAccessibleName("DashBase");
    await expect(mark.locator(".dc-mark__name")).toHaveText("DashBase");
    await expect(mark.locator(".dc-mark__compact")).toBeVisible();
});

for (const width of [320, 601, 768]) {
    test(`DashBase mark stays inside the topbar at ${width}px`, async ({ page }) => {
        await presetLocalStorage(page);
        await page.setViewportSize({ width, height: 740 });
        await gotoApp(page);
        await loadTrip(page);
        await page.locator("#notif-bell").evaluate((element) => {
            (element as HTMLButtonElement).hidden = false;
        });
        const mark = page.locator(".topbar .dc-mark");
        await expect(mark).toBeVisible();
        const bounds = (await mark.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        for (const control of await page.locator(".topbar button").all()) {
            if (!(await control.isVisible())) continue;
            const box = (await control.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
    });
}

test("playback watermark uses the DashBase wordmark", async ({ page }) => {
    await presetLocalStorage(page);
    await gotoApp(page);
    await loadTrip(page);
    await openExport(page);
    const watermark = page.locator("#player-watermark");
    await expect(watermark).toBeVisible();
    await expect(watermark).toHaveText("DashBase");
});
