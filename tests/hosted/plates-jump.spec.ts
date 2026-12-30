import { statSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, type MockClipOptions, mockApi, waitForCloudPlayback } from "./_api.js";
import { editPlate, openPlateDialog } from "./_plates.js";

const REAR_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

interface Reading {
    id: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number | null;
    endSec: number | null;
    box: { x: number; y: number; w: number; h: number };
    corrected: boolean;
    restorable: boolean;
}

function reading(id: string, startSec: number | null, endSec: number | null = startSec): Reading {
    return {
        id,
        number: `B ${id.toUpperCase()} 1`,
        country: "DE",
        city: "Berlin",
        confidence: 0.9,
        startSec,
        endSec,
        box: { x: 40, y: 140, w: 180, h: 50 },
        corrected: false,
        restorable: false,
    };
}

async function mockPlates(page: Page, readings: Reading[], options: MockClipOptions = {}): Promise<void> {
    await mockApi(page, true, true, CLIP, { durationSec: 3, ...options });
    await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
        route.fulfill({ json: { width: 640, height: 360, readings } }),
    );
}

function row(dialog: Locator, id: string): Locator {
    return dialog.locator(`[data-reading-id="${id}"]`);
}

async function expectPausedAt(page: Page, fileSec: number, assetId = ASSET_ID): Promise<void> {
    await expect(page.locator("#dashbase-plate-editor")).toHaveCount(0);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const video = window.__everydashcam.dom.player;
                return video.paused && !video.seeking
                    ? { src: new URL(video.currentSrc).pathname, at: Math.round(video.currentTime * 10) / 10 }
                    : null;
            }),
        )
        .toEqual({ src: `/api/assets/${assetId}/content`, at: fileSec });
}

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("choosing a time closes the dialog and shows that moment", async ({ page }) => {
    await mockPlates(page, [reading("aa", 2, 2.5), reading("bb", null)]);
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const dialog = await openPlateDialog(page);
    await expect(row(dialog, "bb")).toContainText("No time");
    await expect(row(dialog, "bb").locator(".dashbase-plate-jump")).toHaveCount(0);
    await row(dialog, "aa").getByRole("button", { name: "Show in video at 0:02: B AA 1" }).click();
    await expectPausedAt(page, 2);
    await expect(page.locator("#player-current")).toHaveText("0:02");
    await expect(page.locator("#player-play")).toBeFocused();
});

test("times follow the saved cut", async ({ page }) => {
    await mockPlates(page, [reading("aa", 0.1, 0.4), reading("bb", 2, 2.4), reading("cc", 2.8, 2.9)], {
        overlay: { trimStartSec: 1, trimEndSec: 2.5 },
    });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const dialog = await openPlateDialog(page);
    for (const id of ["aa", "cc"]) {
        await expect(row(dialog, id)).toContainText("Outside the cut");
        await expect(row(dialog, id).locator(".dashbase-plate-jump")).toHaveCount(0);
    }
    await expect(dialog.locator("[data-reading-id]").first()).toHaveAttribute("data-reading-id", "aa");
    await row(dialog, "bb")
        .getByRole("button", { name: /at 0:01/ })
        .click();
    await expectPausedAt(page, 2);
    await expect(page.locator("#player-current")).toHaveText("0:01");
});

test("a plate from another camera brings that camera forward", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    const camera = (id: string, channel: string) => ({
        id,
        filename: `2026_0101_100000_${channel}.mp4`,
        contentType: "video/mp4",
        byteSize: statSync(CLIP).size,
        status: "ready",
        kind: "original",
        reviewStatus: "approved",
        hasPoster: false,
        hasGps: false,
        durationSec: 3,
        recordedAt: "2026-01-01T10:00:00.000Z",
        channel,
        overlay: {},
    });
    const front = camera(ASSET_ID, "front");
    const rear = camera(REAR_ID, "rear");
    await page.route(`**/api/assets/${ASSET_ID}`, (route) => route.fulfill({ json: { asset: front } }));
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [front, rear] } }),
    );
    await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
        route.fulfill({ json: { width: 640, height: 360, readings: [reading("aa", 0.5, 1)] } }),
    );
    await page.route(`**/api/assets/${REAR_ID}`, (route) => route.fulfill({ json: { asset: rear } }));
    await page.route(`**/api/assets/${REAR_ID}/content`, (route) => fulfillVideo(route, CLIP));
    let added: { startSec?: number } | null = null;
    await page.route(`**/api/assets/${REAR_ID}/plates`, (route) => {
        if (route.request().method() === "POST") {
            added = route.request().postDataJSON() as { startSec?: number };
            return route.fulfill({ json: { reading: reading("cc", 2) } });
        }
        return route.fulfill({ json: { width: 640, height: 360, readings: [reading("bb", 2, 2.5)] } });
    });

    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAccessibleName("Plates 2");
    let dialog = await openPlateDialog(page);
    await expect(row(dialog, "aa")).toContainText("Front");
    await expect(row(dialog, "bb")).toContainText("Rear");
    await row(dialog, "bb").locator(".dashbase-plate-jump").click();
    await expectPausedAt(page, 2, REAR_ID);

    dialog = await openPlateDialog(page);
    await dialog.getByRole("button", { name: "Add a plate" }).click();
    await expect(dialog.locator(".dashbase-plate-form-note")).toContainText("0:02 (Rear)");
    await dialog.locator("#dashbase-plate-number-new").fill("B CC 1");
    await dialog.locator(".dashbase-plate-form").getByRole("button", { name: "Add a plate" }).click();
    await expect(dialog.locator(".dashbase-plate-editor-status")).toHaveText("Saved");
    expect((added as { startSec?: number } | null)?.startSec).toBeCloseTo(2, 1);

    await row(dialog, "aa").locator(".dashbase-plate-jump").click();
    await expectPausedAt(page, 0.5);
});

test("a vehicle seen several times gets one row that corrects all sightings", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { durationSec: 3, overlay: { trimStartSec: 1, trimEndSec: 3 } });
    const camera = (id: string, channel: string) => ({
        id,
        filename: `2026_0101_100000_${channel}.mp4`,
        contentType: "video/mp4",
        byteSize: statSync(CLIP).size,
        status: "ready",
        kind: "original",
        reviewStatus: "approved",
        hasPoster: false,
        hasGps: false,
        durationSec: 3,
        recordedAt: "2026-01-01T10:00:00.000Z",
        channel,
        overlay: {},
    });
    const front = camera(ASSET_ID, "front");
    const rear = camera(REAR_ID, "rear");
    await page.route(`**/api/assets/${ASSET_ID}`, (route) => route.fulfill({ json: { asset: front } }));
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [front, rear] } }),
    );
    await page.route(`**/api/assets/${REAR_ID}`, (route) => route.fulfill({ json: { asset: rear } }));
    await page.route(`**/api/assets/${REAR_ID}/content`, (route) => fulfillVideo(route, CLIP));
    const same = (id: string, at: number) => ({ ...reading(id, at, at + 0.3), number: "B AA 1" });
    const stored: Record<string, Reading[]> = {
        [ASSET_ID]: [same("aa", 1), same("bb", 2), reading("cc", 1.5)],
        [REAR_ID]: [same("dd", 2.2)],
    };
    const sent: { id: string; body: { number: string; alsoReadingIds?: string[] } }[] = [];
    for (const assetId of [ASSET_ID, REAR_ID]) {
        await page.route(`**/api/assets/${assetId}/plates`, (route) =>
            route.fulfill({ json: { width: 640, height: 360, readings: stored[assetId] } }),
        );
        await page.route(`**/api/assets/${assetId}/plates/*`, (route) => {
            const body = route.request().postDataJSON() as { number: string; alsoReadingIds?: string[] };
            sent.push({ id: new URL(route.request().url()).pathname.split("/").pop() ?? "", body });
            for (const list of Object.values(stored)) {
                for (const item of list) {
                    if (item.number === "B AA 1") Object.assign(item, { number: body.number, corrected: true });
                }
            }
            return route.fulfill({ json: { reading: stored[ASSET_ID]![0], key: "aa" } });
        });
    }

    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAccessibleName("Plates 2");
    const dialog = await openPlateDialog(page);
    await expect(dialog.locator("[data-reading-id]")).toHaveCount(2);
    await expect(row(dialog, "aa")).toContainText("Front");
    await expect(row(dialog, "aa")).toContainText("Rear");
    await expect(row(dialog, "aa").locator(".dashbase-plate-jump")).toHaveText("0:01");

    await editPlate(row(dialog, "aa"));
    await dialog.locator("#dashbase-plate-number-aa").fill("B NEW 2");
    await dialog.getByRole("button", { name: "Save plate" }).click();
    await expect(dialog.locator(".dashbase-plate-editor-status")).toHaveText("Saved");
    expect(sent).toEqual([{ id: "aa", body: expect.objectContaining({ number: "B NEW 2", alsoReadingIds: ["dd"] }) }]);
    await expect(dialog.locator("[data-reading-id]")).toHaveCount(2);
    await expect(row(dialog, "aa")).toContainText("B NEW 2");
    await row(dialog, "aa").locator(".dashbase-plate-jump").click();
    await expectPausedAt(page, 1);
});

test("a vehicle jumps to its first sighting inside the cut", async ({ page }) => {
    await mockPlates(page, [reading("aa", 0.1, 0.4), { ...reading("bb", 2, 2.4), number: "B AA 1" }], {
        overlay: { trimStartSec: 1, trimEndSec: 2.5 },
    });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const dialog = await openPlateDialog(page);
    await expect(dialog.locator("[data-reading-id]")).toHaveCount(1);
    await row(dialog, "aa")
        .getByRole("button", { name: /at 0:01/ })
        .click();
    await expectPausedAt(page, 2);
});

test("pending review offers the same plate dialog", async ({ page }) => {
    await mockPlates(page, [reading("aa", 2)], { reviewStatus: "pending" });
    await page.goto(`/en/pending?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await expect(page.locator("#sidebar #dashbase-plate-opener")).toBeVisible();
    const dialog = await openPlateDialog(page);
    await row(dialog, "aa").locator(".dashbase-plate-jump").click();
    await expectPausedAt(page, 2);
});

test("a long list scrolls inside the dialog", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const readings = Array.from({ length: 15 }, (_, index) => reading(`p${index}`, index / 10));
    await mockPlates(page, readings);
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const dialog = await openPlateDialog(page);
    await expect(dialog.locator("[data-reading-id]")).toHaveCount(15);
    const body = dialog.locator(".dashbase-plate-modal-body");
    expect(await body.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await editPlate(row(dialog, "p14"));
    await expect(row(dialog, "p14").getByRole("button", { name: "Save plate" })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
});

test("the dialog shows loading and then the empty state", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(`**/api/assets/${ASSET_ID}/plates`, async (route) => {
        await gate;
        await route.fulfill({ json: { width: 640, height: 360, readings: [] } });
    });
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const dialog = await openPlateDialog(page);
    await expect(dialog.getByText("Loading plates…")).toBeVisible();
    release();
    await expect(dialog.getByText("No plates stored for this recording.")).toBeVisible();
    await dialog.getByRole("button", { name: "Add a plate" }).click();
    await expect(dialog.locator("#dashbase-plate-number-new")).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog.getByRole("button", { name: "Add a plate" })).toBeFocused();
});

test.describe("failed requests", () => {
    test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of 500/] });

    test("loading can be retried and a failed save keeps the input", async ({ page }) => {
        await mockApi(page, true, true, CLIP, { durationSec: 3 });
        let isDown = true;
        await page.route(`**/api/assets/${ASSET_ID}/plates`, (route) =>
            isDown
                ? route.fulfill({ status: 500, json: { error: "server_error" } })
                : route.fulfill({ json: { width: 640, height: 360, readings: [reading("aa", 1)] } }),
        );
        await page.route(`**/api/assets/${ASSET_ID}/plates/aa`, (route) =>
            route.fulfill({ status: 500, json: { error: "server_error" } }),
        );
        await page.goto(`/en/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        const dialog = await openPlateDialog(page);
        await expect(dialog.getByRole("alert")).toHaveText("Couldn't load the plates.");
        isDown = false;
        await dialog.getByRole("button", { name: "Try again" }).click();
        await editPlate(row(dialog, "aa"));
        await dialog.locator("#dashbase-plate-number-aa").fill("B NEW 2");
        await dialog.getByRole("button", { name: "Save plate" }).click();
        await expect(dialog.getByRole("alert")).toContainText("Couldn't save the plate.");
        await expect(dialog.locator("#dashbase-plate-number-aa")).toHaveValue("B NEW 2");
        await expect(dialog.getByRole("button", { name: "Save plate" })).toBeEnabled();
    });
});

test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } });

    test("jumping brings the video back into view", async ({ page }) => {
        await mockPlates(page, [reading("aa", 2)]);
        await page.goto(`/en/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await page.locator(".dashbase-library-detail-actions").scrollIntoViewIfNeeded();
        await page.locator("#dashbase-plate-opener").evaluate((node) => node.scrollIntoView({ block: "start" }));
        const dialog = await openPlateDialog(page);
        await row(dialog, "aa").locator(".dashbase-plate-jump").tap();
        await expectPausedAt(page, 2);
        await expect(page.locator("#video-grid")).toBeInViewport({ ratio: 0.9 });
    });

    test("jumping closes the pending drawer", async ({ page }) => {
        await mockPlates(page, [reading("aa", 2)], { reviewStatus: "pending" });
        await page.goto(`/en/pending?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await page.locator("#topbar-burger").tap();
        await expect(page.locator("#sidebar")).toHaveAttribute("data-drawer-open", "true");
        const dialog = await openPlateDialog(page);
        await row(dialog, "aa").locator(".dashbase-plate-jump").tap();
        await expectPausedAt(page, 2);
        await expect(page.locator("#sidebar")).not.toHaveAttribute("data-drawer-open", "true");
    });
});
