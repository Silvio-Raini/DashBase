import type { Page } from "@playwright/test";

import { acceptDelete, expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { mockApi, waitForView } from "./_api.js";

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function openSettings(page: Page): Promise<void> {
    const settings = page.locator("#settings-btn");
    if (await settings.isVisible()) {
        await settings.click();
        return;
    }
    await page.locator("#topbar-overflow").click();
    await page.locator("#topbar-overflow-menu").getByRole("button", { name: "Einstellungen", exact: true }).click();
}

async function seedNotification(page: Page): Promise<void> {
    await openSettings(page);
    const modal = page.locator("#settings-modal");
    await expect(modal).toBeVisible();
    const cacheLink = modal.getByRole("link", { name: "Gespeicherte Aufnahmeinfos", exact: true });
    if (await cacheLink.isVisible()) await cacheLink.click();
    else await modal.locator("#settings-jump").selectOption({ label: "Gespeicherte Aufnahmeinfos" });
    await modal.locator("#settings-cache-clear-btn").click();
    const dialog = page.getByRole("dialog", { name: "Gespeicherte Aufnahmeinfos löschen?" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(page.locator("#toast-container")).toBeEmpty();
    await modal.locator("#settings-cache-clear-btn").click();
    await acceptDelete(page);
    await expect(page.locator("#toast-container")).toContainText("Gespeicherte Aufnahmeinfos gelöscht");
    await modal.locator("#settings-modal-header-close").click();
    await expect(modal).toBeHidden();
    const toastClose = page.locator("#toast-container .dc-toast__close");
    if (await toastClose.isVisible()) await toastClose.click();
    await expect(page.locator("#notif-bell")).toBeVisible();
}

for (const [name, width, height, isPhone] of [
    ["desktop", 1280, 800, false],
    ["phone", 390, 844, true],
] as const) {
    test.describe(name, () => {
        test.use({
            viewport: { width, height },
            hasTouch: isPhone,
            isMobile: isPhone,
        });

        test("clearing notifications does not activate the controls behind the panel", async ({ page }) => {
            await mockApi(page, true);
            await page.goto("/de/dashboard");
            await waitForView(page);
            await seedNotification(page);

            const themeBefore = await page.locator("html").getAttribute("class");
            await page.locator("#notif-bell").click();
            const drawer = page.locator("#notif-drawer");
            await expect(drawer).toBeVisible();
            await expect(page.locator("#notif-drawer-clear")).toHaveText("Alle löschen");

            const hits = await page.locator("#notif-drawer-clear").evaluate((button) => {
                const box = button.getBoundingClientRect();
                const points = [
                    [box.left + box.width / 2, box.top + box.height / 2],
                    [box.left + 1, box.top + 1],
                    [box.right - 1, box.top + 1],
                    [box.left + 1, box.bottom - 1],
                    [box.right - 1, box.bottom - 1],
                ];
                return {
                    inert: document.getElementById("notif-drawer")?.inert ?? true,
                    ids: points.map((point) => {
                        const target = document.elementFromPoint(point[0]!, point[1]!);
                        return target instanceof Element ? (target.closest("button")?.id ?? target.id) : "";
                    }),
                };
            });
            expect(hits.inert, "the drawer stays interactive above the platform").toBe(false);
            expect(hits.ids, "every edge of Alle löschen hits the button").toEqual([
                "notif-drawer-clear",
                "notif-drawer-clear",
                "notif-drawer-clear",
                "notif-drawer-clear",
                "notif-drawer-clear",
            ]);

            await page.locator("#notif-drawer-clear").click();
            const dialog = page.getByRole("dialog", { name: "1 Benachrichtigung löschen?" });
            await dialog.getByRole("button", { name: "Abbrechen" }).click();
            await expect(drawer).toBeVisible();
            await expect(page.locator("#notif-drawer-clear")).toBeFocused();
            await page.locator("#notif-drawer-clear").click();
            await dialog.getByRole("button", { name: "Alle löschen" }).click();
            await expect(drawer).toBeHidden();
            await expect(page.locator("#notif-bell")).toBeHidden();
            await expect(page.locator("#settings-modal")).toBeHidden();
            await expect(page.locator("#lang-menu")).toBeHidden();
            expect(await page.locator("html").getAttribute("class")).toBe(themeBefore);
            await expect(page).toHaveURL(/\/de\/dashboard$/);
        });
    });
}
