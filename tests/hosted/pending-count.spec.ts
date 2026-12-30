import { statSync } from "node:fs";
import type { Page } from "@playwright/test";

import { acceptDelete, DESKTOP, expect, MOBILE, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";

const SECOND_ID = "1f8fad5b-d9cb-469f-a165-70867728950f";
const THIRD_ID = "2f8fad5b-d9cb-469f-a165-70867728950a";

interface MockAsset {
    id: string;
    filename: string;
    status: "processing" | "ready" | "failed";
    [key: string]: unknown;
}

function asset(id: string, filename: string, status: MockAsset["status"] = "ready"): MockAsset {
    return {
        id,
        filename,
        status,
        contentType: "video/mp4",
        byteSize: statSync(CLIP).size,
        kind: "original",
        reviewStatus: "pending",
        description: "Morning drive",
        hasPoster: false,
        hasGps: false,
        durationSec: 3,
        recordedAt: "2026-01-01T10:00:00.000Z",
        channel: null,
        tripId: null,
        error: status === "failed" ? "timeout" : null,
        overlay: {},
    };
}

/** A review queue that approval, deletion and finished processing change. */
async function mockQueue(page: Page, assets: MockAsset[]) {
    const server = { assets, holdDelete: Promise.resolve() };
    await mockApi(page, true);
    await page.route("**/api/processing**", (route) => {
        const ids = (new URL(route.request().url()).searchParams.get("ids") ?? "").split(",");
        return route.fulfill({
            json: {
                assets: server.assets
                    .filter((row) => row.status === "processing" || ids.includes(row.id))
                    .map((row) => ({
                        ...row,
                        group: row.id,
                        waitingFor: null,
                        steps: [{ step: "probe", state: row.status === "processing" ? "running" : "done" }],
                    })),
            },
        });
    });
    await page.route("**/api/assets?*", (route) => {
        if (new URL(route.request().url()).searchParams.get("surface") !== "pending") return route.fallback();
        return route.fulfill({ json: { assets: server.assets } });
    });
    await page.route("**/api/assets/**", async (route) => {
        const [, , , id, action] = new URL(route.request().url()).pathname.split("/");
        const row = server.assets.find((item) => item.id === id);
        if (route.request().method() === "DELETE" || action === "approve") {
            if (!action) await server.holdDelete;
            server.assets = server.assets.filter((item) => item.id !== id);
            return route.fulfill({ json: { ok: true } });
        }
        if (!row) return route.fallback();
        if (!action) return route.fulfill({ json: { asset: row } });
        if (action === "channels") return route.fulfill({ json: { assets: [row] } });
        if (action === "content") return fulfillVideo(route, CLIP);
        if (action === "gps") return route.fulfill({ json: { points: [] } });
        if (action === "plates") return route.fulfill({ json: { width: 640, height: 360, readings: [] } });
        return route.fallback();
    });
    return server;
}

const count = (page: Page) => page.locator("#dashbase-pending-list .dashbase-pending-count");
const rows = (page: Page) => page.locator("#dashbase-pending-list li");

function hold(): { held: Promise<void>; release: () => void } {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { held, release };
}

async function expectBesideHeading(page: Page): Promise<void> {
    const title = (await page.locator("#dashbase-pending-list h2").boundingBox())!;
    const badge = (await count(page).boundingBox())!;
    expect(badge.x).toBeGreaterThanOrEqual(title.x + title.width);
    expect(Math.abs(badge.y + badge.height / 2 - (title.y + title.height / 2))).toBeLessThan(2);
}

test.use({
    viewport: DESKTOP,
    tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/],
});

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page, { lang: "de" });
});

test("the heading counts the entries of the review list like the plates button", async ({ page }) => {
    await mockQueue(page, [asset(ASSET_ID, "a.mp4"), asset(SECOND_ID, "b.mp4", "failed")]);
    await page.goto(`/de/pending?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await expect(rows(page)).toHaveCount(2);
    await expect(count(page)).toHaveText("2");
    await expectBesideHeading(page);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAttribute("data-phase", "ready");
    const look = (node: Element) => {
        const style = getComputedStyle(node);
        return [
            style.backgroundColor,
            style.color,
            style.borderRadius,
            style.height,
            style.fontFamily,
            style.fontSize,
            style.fontWeight,
        ];
    };
    expect(await count(page).evaluate(look)).toEqual(
        await page.locator("#dashbase-plate-opener .dashbase-plate-count").evaluate(look),
    );
});

test("deleting lowers the count, also while the server is still answering", async ({ page }) => {
    const server = await mockQueue(page, [
        asset(ASSET_ID, "a.mp4"),
        asset(SECOND_ID, "b.mp4"),
        asset(THIRD_ID, "c.mp4"),
    ]);
    await page.goto(`/de/pending?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await expect(count(page)).toHaveText("3");

    await rows(page).filter({ hasText: "c.mp4" }).getByRole("button", { name: "Löschen" }).click();
    await acceptDelete(page);
    await expect(count(page)).toHaveText("2");

    const slow = hold();
    server.holdDelete = slow.held;
    const reloaded = page.waitForResponse("**/api/assets?surface=pending");
    await rows(page).filter({ hasText: "a.mp4" }).getByRole("button", { name: "Löschen" }).click();
    await acceptDelete(page);
    await expect(page).toHaveURL(new RegExp(SECOND_ID));
    await reloaded;
    await waitForCloudPlayback(page);
    await expect(rows(page)).toHaveCount(1);
    await expect(count(page)).toHaveText("1");
    slow.release();

    await rows(page).getByRole("button", { name: "Löschen" }).click();
    await acceptDelete(page);
    await expect(count(page)).toHaveText("0");
});

test("approval lowers the count shown on return from the library", async ({ page }) => {
    await mockQueue(page, [asset(ASSET_ID, "a.mp4"), asset(SECOND_ID, "b.mp4")]);
    await page.goto(`/de/pending?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await expect(count(page)).toHaveText("2");
    await expect(page.locator("#player-export")).toBeEnabled();
    await page.locator("#player-export").click();
    await page.locator("#export-panel-save-btn").click();
    await expect(page.locator("#dashbase-platform .library-page")).toBeVisible();
    await page.locator('.dashbase-topnav a[href="/de/pending"]').click();
    await expect(count(page)).toHaveText("1");
});

test("finished processing raises the count", async ({ page }) => {
    const server = await mockQueue(page, [asset(ASSET_ID, "a.mp4", "processing")]);
    await page.goto("/de/pending");
    await waitForView(page);
    await expect(page.locator('#dashbase-upload-tray [data-status="processing"]')).toBeVisible();
    await expect(count(page)).toHaveText("0");
    server.assets = [asset(ASSET_ID, "a.mp4")];
    await expect(count(page)).toHaveText("1");
    await expect(page).toHaveURL(new RegExp(ASSET_ID));
});

test.describe("on a phone", () => {
    test.use({ viewport: MOBILE, hasTouch: true, isMobile: true });

    test("the count sits beside the heading in the drawer and follows a deletion", async ({ page }) => {
        await mockQueue(page, [asset(ASSET_ID, "a.mp4"), asset(SECOND_ID, "b.mp4", "failed")]);
        await page.goto(`/de/pending?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await page.locator("#topbar-burger").tap();
        await expect(count(page)).toBeInViewport({ ratio: 1 });
        await expect(count(page)).toHaveText("2");
        await expectBesideHeading(page);
        await rows(page).filter({ hasText: "a.mp4" }).getByRole("button", { name: "Löschen" }).tap();
        await acceptDelete(page);
        await expect(count(page)).toHaveText("1");
        await expect(count(page)).toBeInViewport({ ratio: 1 });
    });
});
