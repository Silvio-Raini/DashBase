import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("copy link is offered only for public or link-only videos", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockApi(page, true, true);

    let visibility = "private";
    await page.route(`**/api/assets/${ASSET_ID}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        const body = route.request().postDataJSON() as { visibility?: string };
        if (body.visibility) visibility = body.visibility;
        return route.fulfill({ json: { ok: true } });
    });

    await page.goto("/en/#/library");
    await waitForView(page);
    await page.locator("#dashbase-platform .media-thumb").click();

    const detail = page.locator("#dashbase-library-detail");
    await expect(detail).toBeVisible();
    const copyLink = detail.getByRole("button", { name: "Copy link" });
    const visibilitySelect = detail.getByLabel("Visibility");
    const status = detail.locator(".dashbase-library-detail-status");

    await expect(visibilitySelect).toHaveValue("private");
    await expect(copyLink).toBeHidden();

    await visibilitySelect.selectOption("public");
    await expect(status).toHaveText("Saved");
    await expect(copyLink).toBeVisible();
    await copyLink.click();
    await expect(status).toHaveText("Link copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`#/v/${ASSET_ID}`);

    await visibilitySelect.selectOption("unlisted");
    await expect(status).toHaveText("Saved");
    await expect(copyLink).toBeVisible();

    await visibilitySelect.selectOption("private");
    await expect(status).toHaveText("Saved");
    await expect(copyLink).toBeHidden();
    expect(visibility).toBe("private");
});

test("copy confirmation stays with the heading, not under the playlists", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockApi(page, true, true);
    await page.goto("/en/#/library");
    await waitForView(page);
    await page.locator("#dashbase-platform .media-thumb").click();

    const detail = page.locator("#dashbase-library-detail");
    await detail.getByLabel("Visibility").selectOption("unlisted");
    await expect(detail.locator(".dashbase-library-detail-status")).toHaveText("Saved");
    await detail.getByRole("button", { name: "Copy link" }).click();

    const status = detail.locator(".dashbase-library-detail-head .dashbase-library-detail-status");
    await expect(status).toHaveText("Link copied");
    await expect(detail.locator(".dashbase-library-detail-playlists")).toBeVisible();
    const statusBox = (await status.boundingBox())!;
    const playlistsBox = (await detail.locator(".dashbase-library-detail-playlists").boundingBox())!;
    expect(statusBox.y + statusBox.height).toBeLessThan(playlistsBox.y);
});

test("a phone shows library details under the player", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, true, true);
    await page.goto(`/en/#/library?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect.poll(() => page.evaluate(() => window.__everydashcam.state.active !== null)).toBe(true);

    const detail = page.locator("#dashbase-library-detail");
    await expect(detail).toBeVisible();
    await expect(page.locator(".topbar-burger")).toBeHidden();
    const box = (await detail.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.width).toBeGreaterThan(300);
    await expect(detail.getByRole("button", { name: "Save" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "Back to library" })).toBeVisible();
    const player = (await page.locator(".viewer").boundingBox())!;
    expect(player.y).toBeLessThan(box.y);
    expect(player.height).toBeGreaterThan(120);
});
