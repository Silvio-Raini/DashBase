import { expect, test } from "./_fixtures.js";

const LANGUAGES = ["en", "ru", "de", "es", "fr", "pt", "zh", "ja", "ko", "pl"];

test.describe("standalone page typography", () => {
    for (const lang of ["en", "ru"]) {
        test(`loads the shared text font across ${lang} page templates`, async ({ page }) => {
            const path = `/404.html?lang=${lang}`;
            await page.goto(path);
            await expect(page.locator("html")).toHaveAttribute("lang", lang);
            const fonts = await page.evaluate(
                async (sample) => {
                    await document.fonts.ready;
                    return {
                        body: getComputedStyle(document.body).fontFamily,
                        available: (await document.fonts.load("16px Inter", sample)).length,
                    };
                },
                lang === "ru" ? "Пример" : "Example",
            );
            expect(fonts.body, path).toMatch(/^"?Inter"?,/);
            expect(fonts.available, `${path} has an Inter face for its language`).toBeGreaterThan(0);
        });
    }

    test("404 page fits a narrow viewport in every language", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        for (const lang of LANGUAGES) {
            await page.goto(`/404.html?lang=${lang}`);
            await expect(page.locator(`article[data-lang="${lang}"]`)).toBeVisible();
            const width = await page.evaluate(async () => {
                await document.fonts.ready;
                return {
                    content: document.documentElement.scrollWidth,
                    viewport: document.documentElement.clientWidth,
                };
            });
            expect(width.content, `${lang} copy does not widen the page`).toBeLessThanOrEqual(width.viewport);
        }
    });
});
