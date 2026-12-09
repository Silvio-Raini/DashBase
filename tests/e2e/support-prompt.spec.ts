// The automatic author note is retired. Feedback still leads with thanks;
// settings must not revive a support note.

import { openFeedbackModal } from "./_feedback-structure.js";

import { DESKTOP, expect, gotoApp, presetLocalStorage, test } from "./_fixtures.js";

test.describe("project support prompt", () => {
    test.beforeEach(async ({ page }) => {
        await presetLocalStorage(page);
        await page.setViewportSize(DESKTOP);
    });

    test("no longer shows the author banner", async ({ page }) => {
        await gotoApp(page, "en");
        await expect(page.locator("#support-banner")).toHaveCount(0);
    });

    test("keeps an author note out of settings", async ({ page }) => {
        await gotoApp(page, "en");
        await page.locator("#settings-btn").click();
        await expect(page.locator("#settings-modal")).toBeVisible();
        await expect(page.locator("#settings-support-note")).toHaveCount(0);
        await expect(page.getByRole("heading", { name: "About & diagnostics" })).toHaveCount(0);
    });

    test("feedback opens with a thank-you before asking for recordings", async ({ page }) => {
        await gotoApp(page, "en");
        await openFeedbackModal(page);

        await expect(page.locator("#feedback-modal")).toBeVisible();
        await expect(page.locator(".feedback-thanks")).toHaveText(
            "Thanks for taking the time to write — it really helps make everydashcam better.",
        );
        const order = await page
            .locator("#feedback-step-recordings")
            .evaluate((step) => Array.from(step.children).map((child) => child.className));
        expect(order[0]).toContain("feedback-thanks");
    });
});
