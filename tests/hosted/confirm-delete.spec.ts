import type { Locator, Page } from "@playwright/test";

import { acceptDelete, boxOf, DESKTOP, expect, MOBILE, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";

test.use({
    viewport: DESKTOP,
    tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/],
});

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

/** Records every DELETE and answers it; the mock clip leaves the lists afterwards. */
async function recordDeletes(page: Page): Promise<string[]> {
    const deleted: string[] = [];
    await page.route("**/api/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === "DELETE") {
            deleted.push(path);
            return route.fulfill({ json: { ok: true } });
        }
        if (path === "/api/assets" && deleted.includes(`/api/assets/${ASSET_ID}`)) {
            return route.fulfill({ json: { assets: [] } });
        }
        return route.fallback();
    });
    return deleted;
}

function confirmation(page: Page): Locator {
    return page.locator("#confirm-delete");
}

/** Cancelling in every way keeps the data and returns focus to the opener. */
async function expectSafeCancel(page: Page, opener: Locator, deleted: string[]): Promise<void> {
    const dialog = confirmation(page);
    const cancel = dialog.locator(".confirm-delete-cancel");
    const confirm = dialog.locator(".confirm-delete-confirm");

    await opener.click();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await dialog.click({ position: { x: 4, y: 4 } });
    await expect(dialog).toHaveCount(0);
    expect(deleted).toEqual([]);
}

test("deleting a recording in the library asks first", async ({ page }) => {
    await mockApi(page, true, true);
    const deleted = await recordDeletes(page);
    await page.goto("/en/library");
    await waitForView(page);
    const card = page.locator("#dashbase-platform .media-card");
    const remove = card.getByRole("button", { name: "Delete", exact: true });
    await expectSafeCancel(page, remove, deleted);
    await expect(card).toHaveCount(1);

    await remove.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Delete recording?" });
    await expect(dialog).toContainText("clip-no-gps.mp4");
    await expect(dialog).toHaveAccessibleDescription(/can't be undone/);
    await expect(page).toHaveURL(/\/en\/library$/);
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => deleted).toEqual([`/api/assets/${ASSET_ID}`]);
});

test("going back closes the confirmation without deleting", async ({ page }) => {
    await mockApi(page, true, true);
    const deleted = await recordDeletes(page);
    await page.goto("/de/library");
    await waitForView(page);
    await page.locator('.dashbase-topnav a[href="/de/dashboard"]').click();
    const remove = page.locator(".dashboard-page .media-card").getByRole("button", { name: "Löschen", exact: true });
    await remove.click();
    await expect(page.getByRole("dialog", { name: "Aufnahme löschen?" })).toBeVisible();
    await page.goBack();
    await expect(confirmation(page)).toHaveCount(0);
    await expect(page.locator(".library-page .media-card")).toHaveCount(1);
    expect(deleted).toEqual([]);
});

test("deleting a pending recording asks first", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { reviewStatus: "pending" });
    const deleted = await recordDeletes(page);
    await page.goto("/en/pending");
    await waitForCloudPlayback(page);
    const list = page.locator("#dashbase-pending-list");
    const remove = list.getByRole("button", { name: "Delete", exact: true });
    await expectSafeCancel(page, remove, deleted);
    await expect(list.locator("li")).toHaveCount(1);
    await remove.click();
    await expect(confirmation(page)).toContainText("clip-no-gps.mp4");
    await acceptDelete(page);
    await expect(list.locator("li")).toHaveCount(0);
    await expect.poll(() => deleted).toEqual([`/api/assets/${ASSET_ID}`]);
});

test("unticking a playlist in the details asks first", async ({ page }) => {
    await mockApi(page, true, true);
    const deleted = await recordDeletes(page);
    await page.route("**/api/collections", (route) =>
        route.fulfill({ json: { collections: [{ id: "alps", name: "Alps", visibility: "private" }] } }),
    );
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const box = page.locator("#dashbase-library-detail").getByRole("checkbox", { name: "Alps" });
    await box.check();
    await expect(page.locator(".dashbase-library-detail-status")).toHaveText("Saved");
    await expectSafeCancel(page, box, deleted);
    await expect(box).toBeChecked();
    await box.click();
    await expect(confirmation(page)).toContainText("Alps");
    await acceptDelete(page);
    await expect(box).not.toBeChecked();
    await expect.poll(() => deleted).toEqual([`/api/collections/alps/assets/${ASSET_ID}`]);
});

test("removing a passkey and revoking a session ask above the settings", async ({ page }) => {
    await mockApi(page, true);
    const deleted = await recordDeletes(page);
    await page.route("**/api/me/passkeys", (route) =>
        route.fulfill({
            json: {
                rpId: null,
                userHandle: "",
                passkeys: deleted.includes("/api/me/passkeys/key")
                    ? []
                    : [{ id: "key", name: "Laptop", createdAt: "2026-01-01T10:00:00.000Z", lastUsedAt: null }],
            },
        }),
    );
    await page.route("**/api/me/sessions", (route) =>
        route.fulfill({
            json: {
                sessions: deleted.includes("/api/me/sessions/other")
                    ? []
                    : [{ id: "other", userAgent: "Test browser", current: false }],
            },
        }),
    );
    await page.goto("/en/dashboard");
    await waitForView(page);
    await page.locator("#settings-btn").click();
    const settings = page.locator("#settings-modal");
    const removeKey = settings.locator(".account-passkeys").getByRole("button", { name: "Remove" });
    await expectSafeCancel(page, removeKey, deleted);
    await expect(settings).toBeVisible();
    await removeKey.click();
    await expect(page.getByRole("dialog", { name: "Remove passkey?" })).toContainText("Laptop");
    await acceptDelete(page);
    await expect(removeKey).toHaveCount(0);

    const revoke = settings.getByRole("button", { name: "Revoke" });
    await revoke.click();
    await expect(page.getByRole("dialog", { name: "Revoke session?" })).toContainText("Test browser");
    await page.keyboard.press("Escape");
    await expect(revoke).toBeFocused();
    await revoke.click();
    await acceptDelete(page);
    await expect(revoke).toHaveCount(0);
    await expect(settings).toBeVisible();
    expect(deleted).toEqual(["/api/me/passkeys/key", "/api/me/sessions/other"]);
});

test("deleting a marker asks from its editor and from the list", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        overlay: {
            markers: [
                { offsetSec: 0.5, text: "first" },
                { offsetSec: 1.5, text: "second" },
            ],
        },
    });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const pins = page.locator(".timeline-marker-hit");
    await expect(pins).toHaveCount(2);

    await page.locator(".timeline-marker-hit[aria-label='first']").click({ button: "right" });
    const editor = page.locator("#marker-modal");
    await expectSafeCancel(page, editor.locator("#marker-modal-delete"), []);
    await expect(editor).toBeVisible();
    await editor.locator("#marker-modal-delete").click();
    await expect(page.getByRole("dialog", { name: "Delete marker?" })).toContainText("first");
    await acceptDelete(page);
    await expect(editor).toBeHidden();
    await expect(pins).toHaveCount(1);

    const listButton = page.locator("#player-marker-list");
    if (await listButton.isVisible()) await listButton.click();
    else {
        await page.locator("#player-overflow").click();
        await page.locator("#player-overflow-menu").getByRole("button", { name: "Trip markers" }).click();
    }
    const remove = page.locator(".marker-list-delete");
    await expectSafeCancel(page, remove, []);
    await remove.click();
    await expect(confirmation(page)).toContainText("second");
    await acceptDelete(page);
    await expect(page.locator("#marker-list-empty")).toBeVisible();
    await expect(page.locator("#marker-list-close")).toBeFocused();
});

test.describe("phone", () => {
    test.use({ viewport: MOBILE, hasTouch: true, isMobile: true });

    test("the confirmation fits the screen and offers 44px targets", async ({ page }) => {
        await mockApi(page, true, true);
        const deleted = await recordDeletes(page);
        await page.goto("/de/library");
        await waitForView(page);
        await page.locator(".media-card").getByRole("button", { name: "Löschen", exact: true }).tap();
        const dialog = page.getByRole("dialog", { name: "Aufnahme löschen?" });
        await expect(dialog).toBeVisible();
        // The entry animation scales the card slightly.
        await dialog.evaluate((node) =>
            Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)),
        );
        const card = await boxOf(page, ".confirm-delete-card");
        expect(card.x).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width).toBeLessThanOrEqual(MOBILE.width);
        for (const name of [".confirm-delete-cancel", ".confirm-delete-confirm"]) {
            const box = await boxOf(page, name);
            expect(box.height, name).toBeGreaterThanOrEqual(44);
            expect(box.width, name).toBeGreaterThanOrEqual(44);
        }
        await dialog.getByRole("button", { name: "Löschen" }).tap();
        await expect.poll(() => deleted).toEqual([`/api/assets/${ASSET_ID}`]);
    });

    test("Escape closes only the confirmation above the pending drawer", async ({ page }) => {
        await mockApi(page, true, true, CLIP, { reviewStatus: "pending" });
        const deleted = await recordDeletes(page);
        await page.goto("/en/pending");
        await waitForCloudPlayback(page);
        await page.locator("#topbar-burger").tap();
        const remove = page.locator("#dashbase-pending-list").getByRole("button", { name: "Delete", exact: true });
        await remove.tap();
        await expect(confirmation(page)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(confirmation(page)).toHaveCount(0);
        await expect(page.locator("#sidebar")).toHaveAttribute("data-drawer-open", "true");
        await remove.tap();
        await confirmation(page).locator(".confirm-delete-confirm").tap();
        await expect.poll(() => deleted).toEqual([`/api/assets/${ASSET_ID}`]);
    });
});
