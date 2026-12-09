import { expect, gotoApp, presetLocalStorage, test } from "./_fixtures.js";

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("keeps the offline entry out of the header", async ({ page }) => {
    await gotoApp(page);
    await expect(page.locator("#offline-use-btn")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Use offline" })).toHaveCount(0);
});
