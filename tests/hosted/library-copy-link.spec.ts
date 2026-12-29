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

    await page.goto("/en/library");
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
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/en/v/${ASSET_ID}`);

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
    await page.goto("/en/library");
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
    await page.goto(`/en/library?assets=${ASSET_ID}`);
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

test("a missing project list does not put a script error in the header", async ({ page }) => {
    await mockApi(page, true, true);
    await page.route("**/api/projects", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({ json: {} });
    });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect.poll(() => page.evaluate(() => window.__everydashcam.state.active !== null)).toBe(true);
    await expect(page.locator(".dashbase-topnav-status")).toHaveText("");
    await expect(page.locator(".dashbase-topnav")).toBeVisible();
});

test("desktop playlist rows stay whole above the pinned actions", async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockApi(page, true, true);
    await page.route(`**/api/assets/${ASSET_ID}`, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({
            json: {
                asset: {
                    id: ASSET_ID,
                    filename: "clip-no-gps.mp4",
                    contentType: "video/mp4",
                    byteSize: 1000,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "approved",
                    hasPoster: false,
                    hasGps: false,
                    durationSec: 10,
                    visibility: "unlisted",
                },
            },
        });
    });
    await page.route("**/api/collections", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({
            json: {
                collections: [
                    { id: "alpen", name: "Alpen", visibility: "private", createdAt: "2026-01-01T00:00:00.000Z" },
                    {
                        id: "stadt",
                        name: "Stadt mit sehr langem Namen",
                        visibility: "private",
                        createdAt: "2026-01-02T00:00:00.000Z",
                    },
                ],
            },
        });
    });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForView(page);
    const detail = page.locator("#dashbase-library-detail");
    await expect(detail.locator(".dashbase-library-detail-playlist")).toHaveCount(2);
    await expect(detail.getByText("Alpen", { exact: true })).toBeVisible();
    await expect(detail.getByText("Stadt mit sehr langem Namen")).toBeVisible();
    await expect(detail.getByRole("button", { name: "New playlist" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "Use as preview image" })).toBeVisible();

    const readLayout = async () =>
        detail.evaluate((panel) => {
            const scroll = panel.querySelector(".dashbase-library-detail-scroll");
            const actions = panel.querySelector(".dashbase-library-detail-actions");
            const list = panel.querySelector(".dashbase-library-detail-playlists");
            if (
                !(scroll instanceof HTMLElement) ||
                !(actions instanceof HTMLElement) ||
                !(list instanceof HTMLElement)
            ) {
                return { clipped: ["missing panel parts"], hidden: ["missing panel parts"] };
            }
            const port = scroll.getBoundingClientRect();
            const pin = actions.getBoundingClientRect();
            const listBox = list.getBoundingClientRect();
            const limit = Math.min(port.bottom, pin.top);
            const clipped: string[] = [];
            const hidden: string[] = [];
            for (const row of list.querySelectorAll(".dashbase-library-detail-playlist")) {
                const box = row.getBoundingClientRect();
                const visibleTop = Math.max(box.top, port.top, listBox.top);
                const visibleBottom = Math.min(box.bottom, limit, listBox.bottom);
                const visible = visibleBottom - visibleTop;
                const name = row.textContent?.trim() ?? "row";
                if (visible <= 0.5) hidden.push(name);
                else if (visible + 0.5 < box.height) clipped.push(name);
            }
            const extra = panel.querySelector(".dashbase-library-detail-playlist-new");
            if (!(extra instanceof HTMLElement)) return { clipped: [...clipped, "missing new playlist"], hidden };
            const extraBox = extra.getBoundingClientRect();
            const extraVisible = Math.min(extraBox.bottom, limit) - Math.max(extraBox.top, port.top);
            if (extraVisible <= 0.5) hidden.push("new playlist");
            else if (extraVisible + 0.5 < extraBox.height) clipped.push("new playlist");
            const preview = panel.querySelector("#dashbase-library-preview");
            if (!(preview instanceof HTMLElement)) return { clipped: [...clipped, "missing preview"], hidden };
            const previewBox = preview.getBoundingClientRect();
            const previewVisible = Math.min(previewBox.bottom, limit) - Math.max(previewBox.top, port.top);
            if (previewVisible <= 0.5) hidden.push("preview");
            else if (previewVisible + 0.5 < previewBox.height) clipped.push("preview");
            return { clipped, hidden };
        });

    const layout = await readLayout();
    expect(layout.clipped).toEqual([]);
    expect(layout.hidden).toEqual([]);

    await detail.getByRole("button", { name: "Copy link" }).click();
    await expect(detail.locator(".dashbase-library-detail-status")).toHaveText("Link copied");
    const copied = await readLayout();
    expect(copied.clipped).toEqual([]);
    expect(copied.hidden).toEqual([]);
});
