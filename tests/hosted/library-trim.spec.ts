import { acceptDelete, expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

const CUT = {
    durationSec: 3,
    overlay: {
        trimStartSec: 1,
        trimEndSec: 2,
        markers: [
            { offsetSec: 0.2, text: "before-cut" },
            { offsetSec: 1.4, text: "inside-cut" },
            { offsetSec: 2.6, text: "after-cut" },
        ],
        events: [{ offsetSec: 0.4, kind: "brake" as const, severity: 1 }],
    },
    gpsPoints: [
        { lat: 52.0, lon: 13.0, t: 0 },
        { lat: 52.1, lon: 13.1, t: 0.5 },
        { lat: 52.2, lon: 13.2, t: 1 },
        { lat: 52.3, lon: 13.3, t: 1.5 },
        { lat: 52.4, lon: 13.4, t: 2 },
        { lat: 52.5, lon: 13.5, t: 2.5 },
        { lat: 52.6, lon: 13.6, t: 3 },
    ],
};

test("the library shows and plays only the saved cut", async ({ page }) => {
    await mockApi(page, true, true, CLIP, CUT);
    await page.goto("/en/library");
    await waitForView(page);

    const card = page.locator("#dashbase-platform .media-thumb");
    await expect(card.locator(".media-duration")).toHaveText("0:01");

    await card.click();
    await expect(page.locator("#dashbase-library-detail")).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { state, dom } = window.__everydashcam;
                const video = dom.player;
                const ready =
                    state.active !== null &&
                    video.currentSrc.includes("/api/assets/") &&
                    video.readyState >= HTMLMediaElement.HAVE_METADATA &&
                    document.getElementById("player-total")?.textContent === "0:01" &&
                    video.currentTime >= 1;
                // The saved cut is one second long and starts at original 1s, so
                // pause in the same turn that playback enters it.
                if (ready) video.pause();
                return ready;
            }),
        )
        .toBe(true);
    await expect(page.locator("#player-total")).toHaveText("0:01");
    await expect(page.locator("#player-current")).toHaveText("0:00");

    await expect
        .poll(() =>
            page.evaluate(() => {
                const trip = window.__everydashcam.state.trips[0];
                if (!trip) return null;
                const rel = trip.records.map((record) => record.unixSeconds - trip.startUtc);
                return {
                    durationSec: trip.timeline.contentDurationSec,
                    records: rel.length,
                    first: rel[0] ?? null,
                    last: rel.at(-1) ?? null,
                    events: trip.events.map((event) => event.relSec),
                };
            }),
        )
        .toEqual({
            durationSec: 1,
            records: 3,
            first: 0,
            last: 1,
            events: [0.4],
        });

    await expect(page.locator(".timeline-marker-hit[aria-label='inside-cut']")).toBeVisible();
    await expect(page.locator(".timeline-marker-hit[aria-label='before-cut']")).toHaveCount(0);
    await expect(page.locator(".timeline-marker-hit[aria-label='after-cut']")).toHaveCount(0);
    await expect(page.locator(".range-overview-marker")).toHaveCount(1);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const notch = document.querySelector(".range-overview-marker");
                return notch instanceof HTMLElement ? Number.parseFloat(notch.style.left) : Number.NaN;
            }),
        )
        .toBeCloseTo(40, 1);

    await page.evaluate(() => {
        window.__everydashcam.dom.player.currentTime = 0;
    });
    await expect
        .poll(() => page.evaluate(() => window.__everydashcam.dom.player.currentTime))
        .toBeGreaterThanOrEqual(0.95);

    await page.evaluate(() => {
        const video = window.__everydashcam.dom.player;
        video.currentTime = 2.6;
    });
    await expect
        .poll(() => page.evaluate(() => window.__everydashcam.dom.player.currentTime))
        .toBeLessThanOrEqual(2.05);
});

test("export and re-trim restore the original timeline", async ({ page }) => {
    await mockApi(page, true, true, CLIP, CUT);
    await page.goto("/en/library");
    await waitForView(page);
    await page.locator("#dashbase-platform .media-thumb").click();
    await expect(page.locator("#player-total")).toHaveText("0:01");
    await expect(page.locator("#player-export")).toBeEnabled();
    await expect(page.locator("#player-export")).toHaveAccessibleName("Re-cut");
    await page.locator("#player-export").click();
    await expect(page.locator("#export-panel-download-mode")).toBeHidden();
    await expect(page.locator("#export-panel")).toBeVisible();
    await expect(page.locator("#player-total")).toHaveText("0:03");
    await expect
        .poll(() =>
            page.evaluate(() => {
                const trip = window.__everydashcam.state.trips[0];
                if (!trip) return null;
                return {
                    durationSec: trip.timeline.contentDurationSec,
                    records: trip.records.length,
                    events: trip.events.map((event) => event.relSec),
                };
            }),
        )
        .toEqual({ durationSec: 3, records: 7, events: [1.4] });
    await expect(page.locator("#export-trim-bar input").nth(0)).toHaveValue("0:01");
    await expect(page.locator("#export-trim-bar input").nth(1)).toHaveValue("0:02");

    await page.locator("#export-panel-close").click();
    await expect(page.locator("#player-total")).toHaveText("0:01");
    await expect
        .poll(() => page.evaluate(() => window.__everydashcam.state.trips[0]?.timeline.contentDurationSec ?? null))
        .toBe(1);
});

test("library details can remove the saved cut", async ({ page }) => {
    await mockApi(page, true, true, CLIP, CUT);
    await page.goto(`/en/#/library?assets=${ASSET_ID}`);
    await waitForView(page);

    const detail = page.locator("#dashbase-library-detail");
    const clear = detail.getByRole("button", { name: "Remove cut" });
    await expect(clear).toBeVisible();
    await clear.click();
    const dialog = page.getByRole("dialog", { name: "Remove cut?" });
    await expect(dialog).toContainText("0:01–0:02");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(clear).toBeFocused();
    await expect(detail.locator(".dashbase-library-detail-status")).toBeHidden();
    await clear.click();
    await acceptDelete(page);
    await expect(detail.locator(".dashbase-library-detail-status")).toHaveText(
        "The cut is gone. The whole recording shows everywhere again.",
    );
    await expect(clear).toBeHidden();
    await expect(detail.getByRole("button", { name: "Save" })).toBeVisible();
});
