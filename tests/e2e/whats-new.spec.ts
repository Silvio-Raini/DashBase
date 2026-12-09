import { expect, gotoApp, presetLocalStorage, test } from "./_fixtures.js";

test("keeps the changelog entry out of the header", async ({ page }) => {
    await presetLocalStorage(page);
    await gotoApp(page, "en");
    await expect(page.locator("#whats-new-btn")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "What's new" })).toHaveCount(0);
});
