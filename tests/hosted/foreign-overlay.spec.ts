import type { Page } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { mockApi, waitForView } from "./_api.js";

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function injectOverlay(page: Page, id: string): Promise<void> {
    await page.evaluate((overlayId) => {
        document.getElementById(overlayId)?.remove();
        const host = document.createElement("div");
        host.id = overlayId;
        host.style.cssText =
            "position:fixed;top:10px;right:0;width:280px;z-index:2147483647;background:#1f2937;color:#fff;padding:12px;";
        const action = document.createElement("button");
        action.id = `${overlayId}-action`;
        action.type = "button";
        action.textContent = "Update";
        action.addEventListener("click", () => {
            host.dataset.updated = "1";
        });
        const close = document.createElement("button");
        close.id = `${overlayId}-close`;
        close.type = "button";
        close.textContent = "Close";
        close.addEventListener("click", () => host.remove());
        host.append(action, close);
        document.body.append(host);
    }, id);
}

async function expectOverlayUsable(page: Page, id: string): Promise<void> {
    const overlay = page.locator(`#${id}`);
    await expect(overlay).toBeVisible();
    expect(await overlay.evaluate((element) => (element as HTMLElement).inert)).toBe(false);
    const hits = await page.locator(`#${id}-close`).evaluate((button) => {
        const box = button.getBoundingClientRect();
        const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return target instanceof Element ? (target.closest("button")?.id ?? target.id) : "";
    });
    expect(hits, "the overlay close control receives the hit").toBe(`${id}-close`);
    await page.locator(`#${id}-action`).click();
    await expect(overlay).toHaveAttribute("data-updated", "1");
    await page.locator(`#${id}-close`).click();
    await expect(overlay).toHaveCount(0);
}

test("a foreign body overlay stays clickable on DashBase views and above settings", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/en/dashboard");
    await waitForView(page);
    await expect(page.locator("#dashbase-platform .page")).toBeVisible();
    await expect(page.locator("main.layout")).toHaveAttribute("inert", "");

    await injectOverlay(page, "late-overlay");
    await expectOverlayUsable(page, "late-overlay");

    await injectOverlay(page, "nav-overlay");
    await page.locator('.dashbase-topnav a[href="/en/library"]').click();
    await waitForView(page);
    await expect(page).toHaveURL(/\/en\/library$/);
    await expect(page.locator("main.layout")).toHaveAttribute("inert", "");
    await expectOverlayUsable(page, "nav-overlay");

    await page.locator("#settings-btn").click();
    const settings = page.locator("#settings-modal");
    await expect(settings).toBeVisible();
    await injectOverlay(page, "settings-overlay");
    await expectOverlayUsable(page, "settings-overlay");
    await expect(settings).toBeVisible();
    await page.locator("#settings-modal-header-close").click();
    await expect(settings).toBeHidden();
});
