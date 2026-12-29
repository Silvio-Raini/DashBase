import { expect, gotoApp, presetLocalStorage, test } from "./_fixtures.js";

test.describe("landing layout", () => {
    test.beforeEach(async ({ page }) => {
        await presetLocalStorage(page, { theme: "light" });
    });

    test("language choices support keyboard selection and focus return", async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoApp(page, "en");
        const toggle = page.locator("#lang-toggle");
        const menu = page.locator("#lang-menu");
        await toggle.focus();
        await page.keyboard.press("Enter");
        await expect(menu.getByRole("menuitemradio", { name: "English", exact: true })).toBeFocused();
        await expect(menu.getByRole("menuitemradio", { name: "English", exact: true })).toHaveAttribute(
            "aria-checked",
            "true",
        );
        await page.keyboard.press("End");
        await expect(menu.getByRole("menuitemradio").last()).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
        await expect(toggle).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Space");
        await expect(menu).toBeHidden();
        await expect(toggle).toBeFocused();
        await toggle.click();
        await menu.getByRole("menuitemradio", { name: "Русский", exact: true }).focus();
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/\/ru\/#\/local$/);
        await expect(page.locator("#landing h1")).toContainText(/[а-яё]/i);
    });
});

test.describe("language menu on touch screens", () => {
    test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

    test("all languages remain reachable in a short landscape window", async ({ page }) => {
        await presetLocalStorage(page);
        await gotoApp(page, "en");
        await page.locator("#lang-toggle").click();
        const menu = page.locator("#lang-menu");
        await expect(menu).toBeVisible();
        const bounds = await menu.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(390);
        const last = menu.getByRole("menuitemradio").last();
        await last.scrollIntoViewIfNeeded();
        await expect(last).toBeInViewport();
        expect((await last.boundingBox())!.height).toBeGreaterThanOrEqual(40);
        await last.click();
        await expect(page).toHaveURL(/\/ko\/#\/local$/);
    });
});
