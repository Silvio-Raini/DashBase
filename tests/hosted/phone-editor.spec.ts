import { expect, pausePlayback, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

const GPS = [
    { lat: 52.0, lon: 13.0, t: 0 },
    { lat: 52.1, lon: 13.1, t: 1 },
    { lat: 52.2, lon: 13.2, t: 2 },
    { lat: 52.3, lon: 13.3, t: 3 },
];

const APPROVED = {
    durationSec: 3,
    overlay: { trimStartSec: 1, trimEndSec: 2 },
    gpsPoints: GPS,
};

const PENDING = {
    durationSec: 3,
    reviewStatus: "pending" as const,
    gpsPoints: GPS,
};

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function openLibrary(
    page: Parameters<typeof mockApi>[0],
    size: { width: number; height: number },
): Promise<void> {
    await page.setViewportSize(size);
    await mockApi(page, true, true, CLIP, APPROVED);
    await page.goto(`/en/#/library?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect(page.locator("#player-play")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__everydashcam?.state?.active != null)).toBe(true);
}

async function openPending(
    page: Parameters<typeof mockApi>[0],
    size: { width: number; height: number },
): Promise<void> {
    await page.setViewportSize(size);
    await mockApi(page, true, true, CLIP, PENDING);
    await page.goto(`/en/#/pending?assets=${ASSET_ID}`);
    await waitForView(page);
    await expect(page.locator("#player-play")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__everydashcam?.state?.active != null)).toBe(true);
}

async function boxes(page: Parameters<typeof mockApi>[0]) {
    return page.evaluate(() => {
        const box = (selector: string) => {
            const el = document.querySelector(selector);
            if (!(el instanceof HTMLElement) || el.hidden) return null;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return null;
            return { y: rect.y, b: rect.bottom, h: rect.height };
        };
        return {
            video: box(".video-frame"),
            chart: box(".player-chart"),
            bar: box("#player-bar"),
            trim: box("#export-trim-bar"),
            save: box("#export-panel-actions"),
        };
    });
}

function stackedWithoutOverlap(upper: { b: number } | null, lower: { y: number } | null, label: string): void {
    expect(upper, `${label} upper`).not.toBeNull();
    expect(lower, `${label} lower`).not.toBeNull();
    expect(upper!.b, label).toBeLessThanOrEqual(lower!.y + 1);
}

test("portrait library playback keeps video, chart and play on the first screen", async ({ page }) => {
    await openLibrary(page, { width: 390, height: 844 });
    await expect(page.locator("#topbar-burger")).toHaveAttribute("aria-label", "Edit details");
    const layout = await boxes(page);
    expect(layout.video).not.toBeNull();
    expect(layout.chart).not.toBeNull();
    expect(layout.bar).not.toBeNull();
    stackedWithoutOverlap(layout.video, layout.chart, "portrait video above chart");
    stackedWithoutOverlap(layout.chart, layout.bar, "portrait chart above bar");
    // The approved clip is one second long and may already have reached its end.
    await pausePlayback(page);
    await page.locator("#player-mini-progress").focus();
    await page.keyboard.press("Home");
    await page.locator("#player-play").click();
    await expect(page.locator("#player-play")).toHaveAttribute("data-paused", "false");
});

test("the details drawer opens from the burger and closes with Escape", async ({ page }) => {
    await openLibrary(page, { width: 390, height: 844 });
    await page.locator("#topbar-burger").click();
    await expect(page.locator("#sidebar")).toHaveAttribute("data-drawer-open", "true");
    await expect(page.locator("#dashbase-library-detail")).toBeVisible();
    await expect(page.locator(".dashbase-library-detail-actions .dc-btn--primary")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#sidebar")).not.toHaveAttribute("data-drawer-open", "true");
    await expect(page.locator("#player-play")).toBeVisible();
});

test("short landscape shows video, chart and the sticky bar without overlap", async ({ page }) => {
    await openLibrary(page, { width: 844, height: 390 });
    const layout = await boxes(page);
    stackedWithoutOverlap(layout.video, layout.chart, "landscape video above chart");
    stackedWithoutOverlap(layout.chart, layout.bar, "landscape chart above bar");
    expect(layout.bar!.b).toBeLessThanOrEqual(390 + 1);
    await expect(page.locator("#player-play")).toBeVisible();
});

test("re-cut keeps trim fields, timeline and save reachable on a phone", async ({ page }) => {
    await openLibrary(page, { width: 390, height: 844 });
    await page.locator("#player-export").click();
    await expect(page.locator("#export-trim-bar")).toBeVisible();
    await expect(page.locator("#export-trim-bar input").first()).toBeVisible();
    await expect(page.locator("#export-panel-actions")).toBeVisible();
    const layout = await boxes(page);
    stackedWithoutOverlap(layout.video, layout.trim, "portrait trim under video");
    stackedWithoutOverlap(layout.trim, layout.chart, "portrait chart under trim");
    stackedWithoutOverlap(layout.chart, layout.bar, "portrait chart above bar in trim");
});

test("short landscape trim keeps the trim row and save clear of the control bar", async ({ page }) => {
    await openLibrary(page, { width: 844, height: 390 });
    await page.locator("#player-export").click();
    await expect(page.locator("#export-trim-bar")).toBeVisible();
    const layout = await boxes(page);
    stackedWithoutOverlap(layout.video, layout.trim, "landscape trim under video");
    stackedWithoutOverlap(layout.trim, layout.bar, "landscape trim above bar");
    await expect(page.locator("#export-panel-actions")).toBeVisible();
    await page.locator(".player-chart").scrollIntoViewIfNeeded();
    const after = await boxes(page);
    stackedWithoutOverlap(after.chart, after.bar, "landscape chart above bar after scroll");
});

test("pending review names the burger after the review list and can approve", async ({ page }) => {
    await openPending(page, { width: 390, height: 844 });
    await expect(page.locator("#topbar-burger")).toHaveAttribute("aria-label", "Pending");
    await page.locator("#topbar-burger").click();
    await expect(page.locator("#dashbase-pending-list")).toBeVisible();
    // The drawer covers the scrim's center; the uncovered strip is on the right.
    await page.locator("#drawer-scrim").click({ position: { x: 360, y: 400 } });
    await expect(page.locator("#sidebar")).not.toHaveAttribute("data-drawer-open", "true");
    await page.locator("#player-export").click();
    await expect(page.locator("#export-trim-bar")).toBeVisible();
    await expect(page.locator("#export-panel-actions")).toBeVisible();
});

test("short landscape pending approve keeps trim and save reachable", async ({ page }) => {
    await openPending(page, { width: 844, height: 390 });
    await page.locator("#player-export").click();
    await expect(page.locator("#export-trim-bar")).toBeVisible();
    await expect(page.locator("#export-panel-actions")).toBeVisible();
    const layout = await boxes(page);
    stackedWithoutOverlap(layout.video, layout.trim, "pending landscape trim under video");
    stackedWithoutOverlap(layout.trim, layout.bar, "pending landscape trim above bar");
});

test("narrow library details stay reachable from the burger", async ({ page }) => {
    await openLibrary(page, { width: 320, height: 700 });
    await expect(page.locator("#topbar-burger")).toHaveAttribute("aria-label", "Edit details");
    await page.locator("#topbar-burger").click();
    await expect(page.locator("#dashbase-library-detail")).toBeVisible();
    await expect(page.locator(".dashbase-library-detail-actions .dc-btn--primary")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#sidebar")).not.toHaveAttribute("data-drawer-open", "true");
    await expect(page.locator("#player-play")).toBeVisible();
});

test("at 320 px re-cut and approve stay reachable without the overflow menu", async ({ page }) => {
    await openLibrary(page, { width: 320, height: 700 });
    const recut = page.locator("#player-export");
    const recutFallback = page.locator("#player-primary-fallback");
    if (await recut.isVisible()) await expect(recut).toBeEnabled();
    else {
        await expect(recutFallback).toBeVisible();
        await expect(recutFallback).toHaveText("Re-cut");
    }
    await expect(page.locator("#player-overflow-menu")).toBeHidden();

    await openPending(page, { width: 320, height: 700 });
    const approve = page.locator("#player-export");
    const approveFallback = page.locator("#player-primary-fallback");
    if (await approve.isVisible()) await expect(approve).toHaveAccessibleName("Approve");
    else {
        await expect(approveFallback).toBeVisible();
        await expect(approveFallback).toHaveText("Approve");
    }
});
