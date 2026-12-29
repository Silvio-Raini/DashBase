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
    await page.goto("/en/#/map");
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
