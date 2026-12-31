import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, loadTrip, pausePlayback, SAMPLE_NOGPS, waitForMetadata } from "./_fixtures.js";

const RECORDING_NAME = "NO20260101-120000-000001F.MP4";
const START_UTC = Date.UTC(2026, 0, 1, 12) / 1000;

/** The synthetic clip is 3 s long. */
export const CLIP_SEC = 3;
export const SHORT_TAIL_OFFSETS = [0, 0.5, 1, 1.5, 2];
export const LONG_TAIL_OFFSETS = [0, 0.5, 1];

/** Accelerating drive; the last speed differs from every earlier one. */
export function speedAt(offset: number): number {
    return 10 + offset * 2;
}

function writeCard(directory: string, offsets: readonly number[]): void {
    mkdirSync(directory, { recursive: true });
    copyFileSync(join(SAMPLE_NOGPS, "clip-no-gps.mp4"), join(directory, RECORDING_NAME));
    const rows = offsets.map(
        (offset, index) =>
            `${START_UTC - 8 * 3600 + offset},A,${50 + offset * 0.0001},10,0,${speedAt(offset) * 100},${10 + index * 5},0,0,${RECORDING_NAME},0,0,0`,
    );
    writeFileSync(join(directory, "GPSData000001.txt"), `$V02\n${rows.join("\n")}\n`);
}

export async function readTimelineEnd(page: Page) {
    return page.evaluate(() => {
        const { state } = window.__everydashcam;
        const chart = state.chart;
        const trip = state.active ? state.trips[state.active.trip] : undefined;
        if (!chart || !trip) return null;
        const series = (index: number) => chart.data.datasets[index]!.data as Array<{ x: number; y: number }>;
        const ms = (sec: number) => Math.round(sec * 1000) / 1000;
        const endOf = (points: Array<{ x: number }>) => (points.length ? ms(points.at(-1)!.x) : null);
        const speed = series(0);
        const accel = series(1);
        // Alpha in the middle of the upper driving lane, just inside the plot's right edge.
        const scale = chart.canvas.width / chart.width;
        const laneAlpha = chart.ctx.getImageData(
            Math.round((chart.chartArea.right - 6) * scale),
            Math.round((chart.chartArea.bottom + 11) * scale),
            1,
            1,
        ).data[3]!;
        return {
            duration: trip.timeline.contentDurationSec,
            stored: trip.records.map((record) => ms(record.unixSeconds - trip.startUtc)),
            speedCount: speed.length,
            accelCount: accel.length,
            speedEnd: endOf(speed),
            accelEnd: endOf(accel),
            speedFlat: speed.at(-1)?.y === speed.at(-2)?.y,
            accelFlat: accel.at(-1)?.y === accel.at(-2)?.y,
            lastSpeed: speed.at(-1)?.y ?? null,
            laneReachesEnd: laneAlpha > 0,
        };
    });
}

/** Shared expectations for the local editor and the cloud player. */
export async function expectTimelineEnd(
    page: Page,
    offsets: readonly number[],
    { isHeld, duration = CLIP_SEC, mediaOffset = 0 }: { isHeld: boolean; duration?: number; mediaOffset?: number },
): Promise<void> {
    const last = offsets.at(-1)!;
    const count = offsets.length + (isHeld ? 1 : 0);
    const end = isHeld ? duration : last;
    await expect
        .poll(() => readTimelineEnd(page))
        .toMatchObject({
            duration,
            stored: offsets,
            speedCount: count,
            accelCount: count,
            speedEnd: end,
            accelEnd: end,
            speedFlat: isHeld,
            accelFlat: isHeld,
            laneReachesEnd: isHeld,
        });
    if (!isHeld) return;

    await page.evaluate(
        (at) => {
            window.__everydashcam.dom.player.currentTime = at;
        },
        mediaOffset + (last + duration) / 2,
    );
    const drawn = (await readTimelineEnd(page))!.lastSpeed!;
    await expect(page.locator("#pm-speed")).toHaveText(drawn.toFixed(1));
    await expect(page.locator("#pm-bar-speed")).toHaveText(drawn.toFixed(1));
}

export async function checkTimelineEndHold(page: Page, directory: string, isHeld: boolean): Promise<void> {
    const offsets = isHeld ? SHORT_TAIL_OFFSETS : LONG_TAIL_OFFSETS;
    writeCard(directory, offsets);
    await loadTrip(page, directory);
    await pausePlayback(page);
    await waitForMetadata(page);
    await expectTimelineEnd(page, offsets, { isHeld });
    if (!isHeld) return;

    // Hovering the held tail names the event that was still active.
    const point = await page.evaluate(() => {
        const chart = window.__everydashcam.state.chart!;
        const rect = chart.canvas.getBoundingClientRect();
        return {
            x: rect.left + chart.scales.x!.getPixelForValue(2.9),
            y: rect.top + (chart.chartArea.top + chart.chartArea.bottom) / 2,
        };
    });
    await page.mouse.move(point.x, point.y);
    await expect(page.locator('.ez-chart-tooltip .inferred-strip-tooltip__row[data-kind="accel"]')).toBeVisible();

    // A rebuild in other units keeps the held tail.
    await page.locator("#pm-speed-toggle").click();
    await expectTimelineEnd(page, offsets, { isHeld });
}
