import { statSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import type { AnalysisFrame, AnalysisPoint, DetectedLane, VideoAnalysis } from "../../src/video-analysis/types.js";
import { chooseArrangementMode, setCameraFlip } from "../e2e/_cameras.js";
import {
    canEncodeHighProfileH264,
    DESKTOP,
    expect,
    installExportCapture,
    pausePlayback,
    presetLocalStorage,
    readTranscodeDoneFields,
    test,
} from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback } from "./_api.js";
import { waitForVideo } from "./_plates.js";

// A still picture, so whatever changes between two frames is the overlay.
const VIDEO = path.join(CLIP, "../../following-distance/vehicle-ahead.mp4");
const REAR_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OPTION = "#export-panel-analysis";
const PREVIEW = ".analysis-preview-canvas";
const CUT = { trimStartSec: 2, trimEndSec: 4 };
const W = 960;
const H = 540;

interface Region {
    x: number;
    y: number;
    w: number;
    h: number;
}

const LEFT: Region = { x: 0.1, y: 0.3, w: 0.25, h: 0.4 };
const RIGHT: Region = { x: 0.65, y: 0.3, w: 0.25, h: 0.4 };

/** Stacked translucent areas make a nearly solid patch, visible in any color. */
function patch({ x, y, w, h }: Region): DetectedLane[] {
    const at = (fx: number, fy: number): AnalysisPoint => [(x + fx * w) * W, (y + fy * h) * H];
    return Array.from({ length: 8 }, (_, i) => ({
        id: `area${i}`,
        direction: "same",
        shape: "polygon",
        points: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)],
        confidence: 0.9,
    }));
}

function analysis(videoId: string, lanesAt: (t: number) => DetectedLane[]): VideoAnalysis {
    const frames = Array.from(
        { length: 25 },
        (_, i): AnalysisFrame => ({
            t: i / 4,
            pedestrians: [],
            cyclists: [],
            vehicles: [],
            trafficSigns: [],
            trafficLights: [],
            lanes: lanesAt(i / 4),
        }),
    );
    return { videoId, fps: 30, width: W, height: H, frames };
}

/** Left until the middle of the cut, right afterwards. */
const moving = (id: string) => analysis(id, (t) => patch(t < 3 ? LEFT : RIGHT));

async function mockAnalysis(page: Page, body: unknown): Promise<void> {
    await mockApi(page, true, true, VIDEO, { durationSec: 6, overlay: CUT });
    await page.route(`**/api/assets/${ASSET_ID}/video-analysis`, (route) => route.fulfill({ json: body }));
}

async function openCustomExport(page: Page): Promise<void> {
    await page.goto(`/en/library?assets=${ASSET_ID}&download=1&mode=custom`);
    await waitForCloudPlayback(page);
    await expect(page.locator("#export-panel-output")).toBeVisible();
}

async function save(page: Page): Promise<void> {
    await page.locator("#export-panel-save-btn").click();
    await expect(page.locator("#export-panel-done-summary")).toBeVisible({ timeout: 90_000 });
}

/** Mean difference per region between two moments of the exported clip. */
function exportedDifferences(page: Page, from: number, to: number, regions: Region[]): Promise<number[]> {
    return page.evaluate(
        async ({ from, to, regions }) => {
            const handle = (window as unknown as { __lastExportHandle: { _buf: Uint8Array<ArrayBuffer> } })
                .__lastExportHandle;
            const url = URL.createObjectURL(new Blob([handle._buf], { type: "video/mp4" }));
            const video = document.createElement("video");
            video.muted = true;
            await new Promise((resolve, reject) => {
                video.onloadeddata = resolve;
                video.onerror = () => reject(new Error("export decode failed"));
                video.src = url;
            });
            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
            const grab = async (time: number) => {
                await new Promise((resolve) => {
                    video.onseeked = resolve;
                    video.currentTime = time;
                });
                ctx.drawImage(video, 0, 0);
                return regions.map(
                    (r) =>
                        ctx.getImageData(
                            Math.round(r.x * canvas.width),
                            Math.round(r.y * canvas.height),
                            Math.round(r.w * canvas.width),
                            Math.round(r.h * canvas.height),
                        ).data,
                );
            };
            const before = await grab(from);
            const after = await grab(to);
            URL.revokeObjectURL(url);
            return before.map((pixels, i) => {
                let sum = 0;
                for (let p = 0; p < pixels.length; p++) sum += Math.abs(pixels[p]! - after[i]![p]!);
                return sum / (pixels.length * 0.75);
            });
        },
        { from, to, regions },
    );
}

/** Share of the preview's width where its painted pixels center, or null when empty. */
function previewCenter(page: Page, selector = PREVIEW): Promise<number | null> {
    return page.locator(selector).evaluate((canvas: HTMLCanvasElement) => {
        const { data, width } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length / 4; i++) {
            if (data[i * 4 + 3]! === 0) continue;
            sum += i % width;
            count += 1;
        }
        return count > 0 ? sum / count / width : null;
    });
}

async function seek(page: Page, time: number): Promise<void> {
    await page.locator("#player").evaluate(async (video: HTMLVideoElement, at) => {
        const done = new Promise((resolve) => video.addEventListener("seeked", resolve, { once: true }));
        video.currentTime = at;
        await done;
    }, time);
}

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
    await installExportCapture(page);
    await page.setViewportSize(DESKTOP);
});

test("the option is off at first and previews the analysis of the shown moment", async ({ page }) => {
    await mockAnalysis(page, moving(ASSET_ID));
    await openCustomExport(page);
    const option = page.getByRole("checkbox", { name: "Show video analysis in the clip" });
    await expect(option).not.toBeChecked();
    await expect(page.locator(PREVIEW)).toHaveCount(0);
    await pausePlayback(page);
    await seek(page, 2.25);

    await option.check();
    await expect.poll(async () => (await previewCenter(page)) ?? 1).toBeLessThan(0.4);
    await seek(page, 3.5);
    await expect.poll(async () => (await previewCenter(page)) ?? 0).toBeGreaterThan(0.6);
    await setCameraFlip(page, "front", "horizontal", true);
    await expect.poll(async () => (await previewCenter(page)) ?? 1).toBeLessThan(0.4);

    await option.uncheck();
    await expect(page.locator(PREVIEW)).toHaveCount(0);
});

test("the exported clip carries the analysis in step with the cut", async ({ page }) => {
    test.setTimeout(120_000);
    await mockAnalysis(page, moving(ASSET_ID));
    await openCustomExport(page);
    test.skip(!(await canEncodeHighProfileH264(page)), "WebCodecs High-profile H.264 encode not available");
    await page.locator(OPTION).check();
    await save(page);
    expect((await readTranscodeDoneFields(page))?.framesEncoded, "the option forces a re-encode").toBeGreaterThan(0);

    const middle: Region = { x: 0.42, y: 0.3, w: 0.16, h: 0.4 };
    const [left, right, between] = await exportedDifferences(page, 0.25, 1.5, [LEFT, RIGHT, middle]);
    expect(left).toBeGreaterThan(15);
    expect(right).toBeGreaterThan(15);
    expect(between).toBeLessThan(5);
    // Both moments lie before the move in the middle of the cut.
    const [same] = await exportedDifferences(page, 0.1, 0.75, [LEFT]);
    expect(same).toBeLessThan(5);
});

test("a sped-up, mirrored clip keeps the analysis on its picture", async ({ page }) => {
    test.setTimeout(120_000);
    await mockAnalysis(
        page,
        analysis(ASSET_ID, (t) => (t < 3 ? patch(LEFT) : [])),
    );
    await openCustomExport(page);
    test.skip(!(await canEncodeHighProfileH264(page)), "WebCodecs High-profile H.264 encode not available");
    await setCameraFlip(page, "front", "horizontal", true);
    await page.locator("#export-panel").getByRole("button", { name: "2x", exact: true }).click();
    await page.locator(OPTION).check();
    await save(page);
    const [left, right] = await exportedDifferences(page, 0.2, 0.8, [LEFT, RIGHT]);
    expect(right).toBeGreaterThan(15);
    expect(left).toBeLessThan(5);
});

test("with two cameras only the analyzed one carries the analysis", async ({ page }) => {
    test.setTimeout(120_000);
    await mockAnalysis(page, {});
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [{ id: ASSET_ID }, { id: REAR_ID }] } }),
    );
    await page.route(`**/api/assets/${REAR_ID}**`, (route) => {
        const rest = new URL(route.request().url()).pathname.replace(`/api/assets/${REAR_ID}`, "");
        if (rest === "/content") return fulfillVideo(route, VIDEO);
        if (rest === "/video-analysis") return route.fulfill({ json: moving(REAR_ID) });
        if (rest === "/plates") return route.fulfill({ json: { width: W, height: H, readings: [] } });
        if (rest === "/gps") return route.fulfill({ json: { points: [] } });
        if (rest !== "") return route.fulfill({ json: {} });
        return route.fulfill({
            json: {
                asset: {
                    id: REAR_ID,
                    filename: "rear.mp4",
                    contentType: "video/mp4",
                    byteSize: statSync(VIDEO).size,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "approved",
                    hasPoster: false,
                    hasGps: false,
                    durationSec: 6,
                    recordedAt: "2026-01-01T10:00:00.000Z",
                    channel: "rear",
                    overlay: CUT,
                },
            },
        });
    });
    await openCustomExport(page);
    test.skip(!(await canEncodeHighProfileH264(page)), "WebCodecs High-profile H.264 encode not available");
    await waitForVideo(page, "#player-rear");
    await chooseArrangementMode(page, "equal");
    await page.locator(OPTION).check();
    const rear = '.video-tile[data-channel="rear"]';
    await expect.poll(() => previewCenter(page, `${rear} ${PREVIEW}`)).not.toBeNull();
    expect(await previewCenter(page, `.video-tile[data-channel="front"] ${PREVIEW}`)).toBeNull();

    const grid = (await page.locator("#video-grid").boundingBox())!;
    const tile = async (selector: string): Promise<Region> => {
        const box = (await page.locator(selector).boundingBox())!;
        return {
            x: (box.x - grid.x) / grid.width,
            y: (box.y - grid.y) / grid.height,
            w: box.width / grid.width,
            h: box.height / grid.height,
        };
    };
    const regions = [await tile(rear), await tile('.video-tile[data-channel="front"]')];
    await save(page);
    const [analyzed, plain] = await exportedDifferences(page, 0.25, 1.5, regions);
    expect(analyzed).toBeGreaterThan(5);
    expect(plain).toBeLessThan(analyzed! / 3);
});

test("a recording without analysis offers no option", async ({ page }) => {
    await mockAnalysis(page, {});
    const answered = page.waitForResponse(`**/api/assets/${ASSET_ID}/video-analysis`);
    await openCustomExport(page);
    await answered;
    await expect(page.locator(OPTION)).toBeHidden();
});
