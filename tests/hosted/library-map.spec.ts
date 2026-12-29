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
