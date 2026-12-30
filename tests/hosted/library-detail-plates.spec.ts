import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";
import { closePlateDialog, editPlate, openPlateDialog } from "./_plates.js";

const READING = {
    id: "11111111-1111-4111-8111-111111111111",
    assetId: ASSET_ID,
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.91,
    startSec: 0,
    endSec: 3,
    box: { x: 40, y: 140, w: 180, h: 50 },
    corrected: false,
    restorable: false,
};

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function expectDetailsWithPlates(page: Page): Promise<void> {
    const detail = page.locator("#dashbase-library-detail");
    const host = detail.locator(".dashbase-library-detail-head + #dashbase-plate-editor-host");
    await expect(host.locator("#dashbase-plate-opener")).toBeVisible();
    await expect(page.locator("#dashbase-plate-opener")).toHaveCount(1);
    await expect(detail.locator('[id^="dashbase-plate-number-"]')).toHaveCount(0);
    for (const id of ["title", "description", "keywords", "visibility", "preview"]) {
        await expect(detail.locator(`#dashbase-library-${id}`)).toBeVisible();
    }
    await expect(detail.locator(".dashbase-library-detail-playlists")).toBeVisible();
}

for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
]) {
    test(`recording details stay editable next to the plates at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await mockApi(page, true, true, CLIP, { durationSec: 3 });
        let reading = { ...READING };
        let savedDescription: string | undefined;
        await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
            route.fulfill({ json: { width: 640, height: 360, readings: [reading] } }),
        );
        await page.route(`**/api/assets/${ASSET_ID}/plates/*`, (route) => {
            const body = route.request().postDataJSON() as { number: string };
            reading = { ...reading, number: body.number, corrected: true };
            return route.fulfill({ json: { reading } });
        });
        await page.route(`**/api/assets/${ASSET_ID}`, (route) => {
            if (route.request().method() !== "PATCH") return route.fallback();
            savedDescription = (route.request().postDataJSON() as { description?: string }).description;
            return route.fulfill({ json: { ok: true } });
        });

        await page.goto(`/en/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await expectDetailsWithPlates(page);

        const title = page.locator("#dashbase-library-title");
        await title.fill("Morning drive");
        const editor = await openPlateDialog(page);
        const card = editor.locator(`[data-reading-id="${READING.id}"]`);
        await editPlate(card);
        await card.locator(`#dashbase-plate-number-${READING.id}`).fill("B XY 9999");
        await card.getByRole("button", { name: "Save plate" }).click();
        await expect(editor.locator(".dashbase-plate-editor-status")).toHaveText("Saved");
        await expect(card).toContainText("B XY 9999");
        await closePlateDialog(page);
        await expectDetailsWithPlates(page);
        await expect(title).toHaveValue("Morning drive");

        await page.locator(".dashbase-library-detail-actions .dc-btn--primary").click();
        await expect(page.locator(".dashbase-library-detail-status")).toHaveText("Saved");
        expect(savedDescription).toBe("Morning drive");
    });
}

test("recording details stay next to an empty plate list", async ({ page }) => {
    await mockApi(page, true, true);
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAccessibleName("Plates 0");
    await expectDetailsWithPlates(page);
    await openPlateDialog(page);
    await expect(page.locator(".dashbase-plate-editor-empty")).toBeVisible();
});

test.describe("failed plate list", () => {
    test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of 500/] });

    test("recording details stay when the plate list fails to load", async ({ page }) => {
        await mockApi(page, true, true);
        await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
            route.fulfill({ status: 500, json: { error: "server_error" } }),
        );
        await page.goto(`/en/library?assets=${ASSET_ID}`);
        await waitForView(page);
        await expect(page.locator("#dashbase-plate-opener")).toHaveAttribute("data-phase", "failed");
        await expectDetailsWithPlates(page);
        const editor = await openPlateDialog(page);
        await expect(editor.getByRole("alert")).toHaveText("Couldn't load the plates.");
    });
});

test("the mouse wheel passes a long playlist list to reach the end of the details", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await mockApi(page, true, true);
    await page.route("**/api/collections", (route) =>
        route.fulfill({
            json: {
                collections: Array.from({ length: 6 }, (_, index) => ({
                    id: `list-${index}`,
                    name: `List ${index}`,
                    visibility: "private",
                    createdAt: "2026-01-01T00:00:00.000Z",
                })),
            },
        }),
    );
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const list = page.locator(".dashbase-library-detail-playlists");
    await expect(list.locator("input")).toHaveCount(6);
    await expect.poll(() => list.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    const box = (await list.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const scroll = page.locator(".dashbase-library-detail-scroll");
    await expect(async () => {
        await page.mouse.wheel(0, 200);
        const remaining = await scroll.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
        expect(remaining).toBeLessThan(2);
    }).toPass({ timeout: 10_000, intervals: [100] });
});
