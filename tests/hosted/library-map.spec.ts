import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

const POINTS = [
    { lat: 52.0, lon: 13.0, t: 0 },
    { lat: 52.1, lon: 13.1, t: 1 },
    { lat: 52.2, lon: 13.2, t: 2 },
    { lat: 52.3, lon: 13.3, t: 3 },
];

test("the overview map draws only the saved cut", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        overlay: { trimStartSec: 1, trimEndSec: 2 },
        gpsPoints: POINTS,
    });
    await page.goto("/en/map");
    await waitForView(page);
    await expect(page.locator(".route-map-canvas")).toBeVisible();

    const tracks = await page.evaluate(async () => {
        const response = await fetch("/api/tracks");
        return (await response.json()) as { tracks: { points: { t: number }[] }[] };
    });
    expect(tracks.tracks[0]?.points.map((point) => point.t)).toEqual([0, 1, 2, 3]);

    const gps = await page.evaluate(async (id) => {
        const response = await fetch(`/api/assets/${id}/gps`);
        return (await response.json()) as { points: { t: number }[] };
    }, ASSET_ID);
    expect(gps.points.map((point) => point.t)).toEqual([0, 1, 2, 3]);

    await expect
        .poll(() =>
            page.evaluate(() => {
                const host = document.querySelector(".route-map");
                return host && "drawnRoutes" in host ? (host as { drawnRoutes?: number[][][] }).drawnRoutes : null;
            }),
        )
        .toEqual([
            [
                [13.1, 52.1],
                [13.2, 52.2],
            ],
        ]);
});

test("hover shows the library poster and a click opens the cut time", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        overlay: { trimStartSec: 1, trimEndSec: 2 },
        gpsPoints: POINTS,
        hasPoster: true,
    });
    await page.goto("/en/map");
    await waitForView(page);
    const canvas = page.locator(".route-map-canvas");
    await expect(canvas).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const host = document.querySelector(".route-map");
                return host && "drawnRoutes" in host ? (host as { drawnRoutes?: unknown[] }).drawnRoutes?.length : 0;
            }),
        )
        .toBe(1);

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    const preview = page.locator(".route-map-preview");
    await expect(preview).toBeVisible();
    await expect(preview.locator("img")).toHaveAttribute("src", `/api/assets/${ASSET_ID}/poster`);

    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(page).toHaveURL(new RegExp(`/en/library\\?assets=${ASSET_ID}&t=`));
    const opened = new URL(page.url());
    const editorTime = Number(opened.searchParams.get("t"));
    expect(editorTime).toBeGreaterThan(0.2);
    expect(editorTime).toBeLessThan(0.8);
    // The cut starts at file second 1, and the clock floors half seconds to 0:00.
    await expect
        .poll(() => page.locator("#player").evaluate((video: HTMLVideoElement) => video.currentTime), {
            timeout: 15_000,
        })
        .toBeGreaterThan(1.2);
});

test("hover without a poster shows the library placeholder", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        gpsPoints: POINTS,
        hasPoster: false,
    });
    await page.goto("/en/map");
    await waitForView(page);
    const canvas = page.locator(".route-map-canvas");
    await expect(canvas).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const host = document.querySelector(".route-map");
                return host && "drawnRoutes" in host ? (host as { drawnRoutes?: unknown[] }).drawnRoutes?.length : 0;
            }),
        )
        .toBe(1);

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    const preview = page.locator(".route-map-preview");
    await expect(preview).toBeVisible();
    await expect(preview.locator(".poster-fallback")).toHaveText("●");
    await expect(preview.locator("img")).toHaveCount(0);
});

test.describe("phone map", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test("a tap opens the route time and shows no preview", async ({ page }) => {
        await mockApi(page, true, true, CLIP, {
            durationSec: 3,
            overlay: { trimStartSec: 1, trimEndSec: 2 },
            gpsPoints: POINTS,
            hasPoster: true,
        });
        await page.goto("/en/map");
        await waitForView(page);
        const canvas = page.locator(".route-map-canvas");
        await expect(canvas).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const host = document.querySelector(".route-map");
                    return host && "drawnRoutes" in host
                        ? (host as { drawnRoutes?: unknown[] }).drawnRoutes?.length
                        : 0;
                }),
            )
            .toBe(1);

        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
        await expect(page.locator(".route-map-preview")).toBeHidden();
        await expect(page).toHaveURL(new RegExp(`/en/library\\?assets=${ASSET_ID}&t=`));
        const editorTime = Number(new URL(page.url()).searchParams.get("t"));
        expect(editorTime).toBeGreaterThan(0.2);
        expect(editorTime).toBeLessThan(0.8);
    });
});

const POSTER_BEFORE = Buffer.from(
    "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAYHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgBaAKAAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AiwEo38AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/9k=",
    "base64",
);
const POSTER_AFTER = Buffer.from(
    "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABwEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgBaAKAAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AjgDf0sAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/9k=",
    "base64",
);

test("hover loads the library poster after the preview was replaced", async ({ page }) => {
    await mockApi(page, true, true, CLIP, {
        durationSec: 3,
        gpsPoints: POINTS,
        hasPoster: true,
    });
    let poster = POSTER_BEFORE;
    await page.route(`**/api/assets/${ASSET_ID}/poster`, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "image/jpeg",
            headers: { "cache-control": "private, no-cache" },
            body: poster,
        });
    });

    await page.goto("/en/map");
    await waitForView(page);
    const canvas = page.locator(".route-map-canvas");
    await expect(canvas).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const host = document.querySelector(".route-map");
                return host && "drawnRoutes" in host ? (host as { drawnRoutes?: unknown[] }).drawnRoutes?.length : 0;
            }),
        )
        .toBe(1);

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const preview = page.locator(".route-map-preview");
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(preview).toBeVisible();
    await expect(preview.locator("img")).toHaveAttribute("src", `/api/assets/${ASSET_ID}/poster`);
    await expect.poll(() => previewPixel(page)).toEqual(expect.objectContaining({ red: true }));

    poster = POSTER_AFTER;
    await page.goto("/en/map");
    await waitForView(page);
    await expect(canvas).toBeVisible();
    const again = await canvas.boundingBox();
    expect(again).not.toBeNull();
    await page.mouse.move(again!.x + again!.width / 2, again!.y + again!.height / 2);
    await expect(preview).toBeVisible();
    await expect(preview.locator("img")).toHaveAttribute("src", `/api/assets/${ASSET_ID}/poster`);
    await expect.poll(() => previewPixel(page)).toEqual(expect.objectContaining({ blue: true }));
});

async function previewPixel(page: Page): Promise<{ red: boolean; blue: boolean } | null> {
    return page.locator(".route-map-preview img").evaluate((img: HTMLImageElement) => {
        if (!img.complete || img.naturalWidth === 0) return null;
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.drawImage(img, 0, 0, 1, 1);
        const pixel = context.getImageData(0, 0, 1, 1).data;
        const red = pixel[0] ?? 0;
        const green = pixel[1] ?? 0;
        const blue = pixel[2] ?? 0;
        return { red: red > blue && red > green, blue: blue > red && blue > green };
    });
}
