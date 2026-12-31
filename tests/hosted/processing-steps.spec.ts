import type { Page } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

const REAR_ID = "3f8fad5b-d9cb-469f-a165-70867728950b";
const STEPS = ["probe", "poster", "gps", "playback", "plates"];

interface MockProcessing {
    id: string;
    filename: string;
    byteSize: number;
    status: "processing" | "ready" | "failed";
    channel: string | null;
    group: string;
    waitingFor: "cameras" | "upload" | null;
    steps: { step: string; state: string; durationMs?: number }[];
}

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

function steps(...states: string[]): MockProcessing["steps"] {
    return STEPS.map((step, index) => ({ step, state: states[index] ?? "waiting" }));
}

function recording(overrides: Partial<MockProcessing> = {}): MockProcessing {
    return {
        id: ASSET_ID,
        filename: "2026_0601_120000_F.MP4",
        byteSize: 200_000_000,
        status: "processing",
        channel: "front",
        group: "stem:2026_0601_120000_",
        waitingFor: null,
        steps: steps("done", "done", "skipped", "skipped", "running"),
        ...overrides,
    };
}

/** Serves the processing list and a pending list that fills once the recording is ready. */
async function mockProcessing(page: Page, initial: MockProcessing[]) {
    let releaseRear = (): void => undefined;
    const rearHeld = new Promise<void>((resolve) => {
        releaseRear = resolve;
    });
    const server = { assets: initial, completions: [] as { expected?: string[] }[], releaseRear };
    await mockApi(page, true, true, undefined, { reviewStatus: "pending" });
    await page.route("**/api/processing**", (route) => {
        const ids = (new URL(route.request().url()).searchParams.get("ids") ?? "").split(",");
        return route.fulfill({
            json: { assets: server.assets.filter((asset) => asset.status === "processing" || ids.includes(asset.id)) },
        });
    });
    await page.route("**/api/assets?*", (route) => {
        if (new URL(route.request().url()).searchParams.get("surface") !== "pending") return route.fallback();
        const ready = server.assets.filter((asset) => asset.id === ASSET_ID && asset.status === "ready");
        return route.fulfill({
            json: {
                assets: ready.map((asset) => ({
                    id: asset.id,
                    filename: asset.filename,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "pending",
                    byteSize: asset.byteSize,
                    hasPoster: false,
                    durationSec: 10,
                    failedSteps: asset.steps.filter(({ state }) => state === "failed").map(({ step }) => step),
                })),
            },
        });
    });
    await page.route("**/api/uploads**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "GET") return route.fulfill({ json: { uploads: [] } });
        if (path === "/api/uploads") {
            const { filename } = request.postDataJSON() as { filename: string };
            const id = filename.includes("_R") ? REAR_ID : ASSET_ID;
            return route.fulfill({
                json: { uploadId: id, assetId: id, partSize: 8 * 1024 * 1024, partCount: 1, filename },
            });
        }
        const id = path.split("/")[3]!;
        if (path.endsWith("/part-url")) return route.fulfill({ json: { url: `/api/uploads/${id}/bytes` } });
        if (request.method() === "PUT") {
            // Both cameras upload together; the rear one finishes second.
            if (id === REAR_ID) await rearHeld;
            return route.fulfill({ json: { etag: "etag-1" } });
        }
        if (path.endsWith("/complete")) {
            server.completions.push(request.postDataJSON() as { expected?: string[] });
            server.assets.push(
                id === REAR_ID
                    ? recording({ id, filename: "2026_0601_120000_R.MP4", channel: "rear", steps: steps("running") })
                    : recording(),
            );
        }
        return route.fulfill({ json: { ok: true } });
    });
    return server;
}

test("an upload shows each processing step and reaches pending when all have finished", async ({ page }) => {
    const server = await mockProcessing(page, []);
    await page.goto("/de/library");
    await waitForView(page);
    await page
        .locator('.library-tools input[type="file"]')
        .first()
        .setInputFiles([
            { name: "2026_0601_120000_F.MP4", mimeType: "video/mp4", buffer: Buffer.alloc(1024) },
            { name: "2026_0601_120000_R.MP4", mimeType: "video/mp4", buffer: Buffer.alloc(1024) },
        ]);
    const tray = page.locator("#dashbase-upload-tray");
    const rows = tray.locator('.dashbase-upload-tray-row[data-status="processing"]');
    await expect(rows).toHaveCount(1);
    server.releaseRear();
    await expect(rows).toHaveCount(2);
    expect(server.completions.map((body) => body.expected)).toEqual([["2026_0601_120000_R.MP4"], []]);
    await expect(tray.locator(".dashbase-upload-tray-head strong")).toHaveText("Aufnahmen in Verarbeitung (2)");
    const front = rows.first();
    await expect(front).toContainText("Vorderansicht");
    await expect(front.locator(".dashbase-processing-step")).toHaveText([
        "VideodatenFertig",
        "VorschaubildFertig",
        "GPS-TrackKeine GPS-Daten",
        "WiedergabekopieNicht nötig",
        "VideoanalyseLäuft…",
    ]);
    await expect(tray.getByRole("button", { name: "Ausstehend" })).toHaveCount(0);

    await page.locator('.dashbase-topnav a[href="/de/pending"]').click();
    await waitForView(page);
    await expect(rows).toHaveCount(2);
    await expect(page.locator(".dashbase-pending-row")).toHaveCount(0);

    server.assets[0] = recording({
        waitingFor: "cameras",
        steps: steps("done", "done", "skipped", "skipped", "done"),
    });
    await expect(front).toContainText("Wartet auf die anderen Kameras");

    server.assets = server.assets.map((asset) => ({
        ...asset,
        status: "ready",
        waitingFor: null,
        steps: steps("done", "done", "skipped", "skipped", "done"),
    }));
    await expect(tray.locator(".dashbase-upload-tray-head strong")).toHaveText("Bereit zur Prüfung");
    await expect(page.locator(".dashbase-pending-row")).toContainText("2026_0601_120000_F.MP4");
    await expect(page).toHaveURL(new RegExp(`assets=${ASSET_ID}`));
});

test("a step that failed for good stays visible in the list and on the pending recording", async ({ page }) => {
    const server = await mockProcessing(page, [recording()]);
    await page.goto("/en/pending");
    await waitForView(page);
    const tray = page.locator("#dashbase-upload-tray");
    await expect(tray.locator('[data-step="analysis"]')).toContainText("In progress…");
    server.assets = [recording({ status: "ready", steps: steps("done", "done", "done", "skipped", "failed") })];
    await expect(tray.locator(".dashbase-upload-tray-head strong")).toHaveText("Finished with errors");
    await expect(tray.locator('[data-step="analysis"]')).toHaveText("Video analysisFailed");
    await expect(tray).toContainText("You can still review this recording.");
    await expect(page.locator(".dashbase-pending-warning")).toHaveText("Failed: Plates");
});

/** A recording whose earlier steps are done and whose video analysis parts are in the given states. */
function analyzed(plates: string, distance: string, analysis: string): MockProcessing["steps"] {
    const part = (step: string, state: string, durationMs: number) =>
        state === "done" ? { step, state, durationMs } : { step, state };
    return [
        ...steps("done", "done", "done", "skipped").slice(0, 4),
        part("plates", plates, 12000),
        part("distance", distance, 20000),
        part("analysis", analysis, 48000),
    ];
}

for (const { locale, name, running, done, partly, warning, viewport } of [
    {
        locale: "de",
        name: "Videoanalyse",
        running: "Läuft…",
        done: "Fertig",
        partly: "Teilweise fehlgeschlagen",
        warning: "Fehlgeschlagen: Kennzeichen, Abstand nach vorn",
        viewport: { width: 320, height: 640 },
    },
    {
        locale: "en",
        name: "Video analysis",
        running: "In progress…",
        done: "Done",
        partly: "Partly failed",
        warning: "Failed: Plates, Distance ahead",
        viewport: { width: 1280, height: 800 },
    },
]) {
    test(`plates and distance are part of one video analysis step (${locale})`, async ({ page }) => {
        await page.setViewportSize(viewport);
        const server = await mockProcessing(page, [recording({ steps: analyzed("running", "waiting", "waiting") })]);
        await page.goto(`/${locale}/pending`);
        await waitForView(page);
        const tray = page.locator("#dashbase-upload-tray");
        const row = tray.locator('[data-step="analysis"]');
        const state = row.locator(".dashbase-processing-step-state");
        await expect(tray.locator(".dashbase-processing-step")).toHaveCount(5);
        await expect(tray.locator('[data-step="plates"], [data-step="distance"]')).toHaveCount(0);
        await expect(row).toHaveText(`${name}${running}`);

        // Between two jobs the row keeps running and its spinner keeps turning.
        const spinner = await row.locator("svg").elementHandle();
        server.assets = [recording({ steps: analyzed("done", "waiting", "waiting") })];
        await expect(tray.locator(".dashbase-upload-tray-bar > i")).toHaveAttribute("style", /71%/);
        await expect(state).toHaveText(running);
        expect(await spinner!.evaluate((node) => node.isConnected)).toBe(true);

        server.assets = [recording({ waitingFor: "cameras", steps: analyzed("done", "done", "done") })];
        await expect(row).toHaveText(`${name}${done} · 80000 ms`);

        server.assets = [recording({ status: "ready", steps: analyzed("failed", "failed", "done") })];
        await expect(row).toHaveAttribute("data-state", "failed");
        await expect(state).toHaveText(partly);
        await expect(row.locator(".dashbase-processing-step-detail")).toHaveText(warning);
        const body = tray.locator(".dashbase-upload-tray-body");
        expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await expect(page.locator(".dashbase-pending-warning")).toHaveText(warning);
    });
}

for (const { locale, done, viewport } of [
    { locale: "de", done: "Fertig", viewport: { width: 1280, height: 800 } },
    { locale: "en", done: "Done", viewport: { width: 320, height: 640 } },
]) {
    test(`done steps show their duration and keep it after a reload (${locale})`, async ({ page }) => {
        await page.setViewportSize(viewport);
        const timed = (plates: string, distance = "waiting"): MockProcessing["steps"] => [
            { step: "probe", state: "done", durationMs: 1840 },
            { step: "poster", state: "done" },
            { step: "gps", state: "failed", durationMs: 500 },
            { step: "playback", state: "done", durationMs: 1_234_567 },
            { step: "plates", state: plates, durationMs: plates === "done" ? 0 : 500 },
            { step: "distance", state: distance, durationMs: 500 },
        ];
        const server = await mockProcessing(page, [recording({ steps: timed("running") })]);
        await page.goto(`/${locale}/pending`);
        await waitForView(page);
        const tray = page.locator("#dashbase-upload-tray");
        const labels = tray.locator(".dashbase-processing-step-state");
        const expectDurations = async () => {
            await expect(labels.nth(0)).toHaveText(`${done} · 1840 ms`);
            await expect(labels.nth(1), "a step from before durations were stored").toHaveText(done);
            await expect(labels.nth(3)).toHaveText(`${done} · 1234567 ms`);
            await expect(labels.filter({ hasText: " ms" })).toHaveCount(2);
        };
        await expectDurations();
        const body = tray.locator(".dashbase-upload-tray-body");
        expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        const name = tray.locator('[data-step="playback"] .dashbase-processing-step-name');
        expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

        await page.reload();
        await waitForView(page);
        await expectDurations();

        server.assets = [recording({ steps: timed("done", "skipped") })];
        await expect(labels.nth(4)).toHaveText(`${done} · 0 ms`);
    });
}

for (const { locale, done, expand, stepsLabel, viewport } of [
    {
        locale: "de",
        done: "Fertig",
        expand: "Uploads ausklappen",
        stepsLabel: "Verarbeitungsschritte für 2026_0601_120000_F.MP4",
        viewport: { width: 1280, height: 800 },
    },
    {
        locale: "en",
        done: "Done",
        expand: "Expand uploads",
        stepsLabel: "Processing steps for 2026_0601_120000_F.MP4",
        viewport: { width: 360, height: 740 },
    },
]) {
    test(`a finished recording folds its steps and keeps them across reloads (${locale})`, async ({ page }) => {
        await page.setViewportSize(viewport);
        const server = await mockProcessing(page, [recording()]);
        await page.goto(`/${locale}/library`);
        await waitForView(page);
        const tray = page.locator("#dashbase-upload-tray");
        const row = tray.locator(".dashbase-upload-tray-row");
        const list = row.locator(".dashbase-processing-steps");
        const toggle = row.getByRole("button", { name: stepsLabel });
        await expect(list).toBeVisible();
        await expect(toggle).toHaveCount(0);

        server.assets = [
            recording({
                status: "ready",
                steps: steps("done", "done", "skipped", "skipped", "done").map((step) => ({
                    ...step,
                    durationMs: 1840,
                })),
            }),
        ];
        await expect(row).toHaveAttribute("data-status", "done");
        await expect(list).toHaveCount(0);
        await expect(toggle).toHaveAttribute("aria-expanded", "false");

        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(toggle).toBeFocused();
        await expect(row.locator('[data-step="analysis"] .dashbase-processing-step-state')).toHaveText(
            `${done} · 1840 ms`,
        );
        const body = tray.locator(".dashbase-upload-tray-body");
        expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

        await page.reload();
        await waitForView(page);
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(list).toBeVisible();

        await toggle.press("Enter");
        await expect(list).toHaveCount(0);
        await tray.locator('[data-focus="pending"]').click();
        await expect(page).toHaveURL(new RegExp(`/${locale}/pending`));
        await expect(body).toBeHidden();
        await expect(page.locator("body")).toHaveClass(/dashbase-editor/);
        const layout = (await page.locator("main.layout").boundingBox())!;
        const box = (await tray.boundingBox())!;
        expect(layout.y + layout.height, "the editor ends above the collapsed tray").toBeLessThanOrEqual(box.y);

        await page.reload();
        await waitForView(page);
        await tray.getByRole("button", { name: expand }).click();
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await toggle.click();
        await expect(row.locator('[data-step="probe"]')).toContainText(`${done} · 1840 ms`);

        await tray.locator('[data-focus="dismiss"]').click();
        await expect(tray).toBeHidden();
        const polled = page.waitForResponse("**/api/processing**");
        await page.reload();
        await polled;
        await waitForView(page);
        await expect(tray).toBeHidden();
    });
}

test("a recording that finished during a reload comes back, and a retried one is followed again", async ({ page }) => {
    const server = await mockProcessing(page, [recording()]);
    await page.goto("/en/library");
    await waitForView(page);
    const tray = page.locator("#dashbase-upload-tray");
    const row = tray.locator(".dashbase-upload-tray-row");
    await expect(row).toHaveAttribute("data-status", "processing");
    server.assets = [recording({ status: "failed", steps: steps("failed", "skipped", "skipped", "skipped") })];
    await page.reload();
    await waitForView(page);
    await expect(row).toHaveAttribute("data-status", "unprocessed");
    await row.locator(".dashbase-processing-toggle").click();
    await expect(row.locator('[data-step="probe"]')).toHaveText("Video detailsFailed");

    server.assets = [recording()];
    await page.evaluate(
        (id) => window.dispatchEvent(new CustomEvent("dashbase:processing-started", { detail: id })),
        ASSET_ID,
    );
    await expect(row).toHaveAttribute("data-status", "processing");
    await expect(row.locator('[data-step="analysis"]')).toContainText("In progress…");
});

test("processing survives a reload, fits a phone and stays closed once dismissed", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mockProcessing(page, [
        recording({ steps: steps("done", "failed", "retrying", "skipped", "waiting") }),
        recording({ id: REAR_ID, filename: "2026_0601_120000_R.MP4", channel: "rear" }),
    ]);
    await page.goto("/de/library");
    await waitForView(page);
    const tray = page.locator("#dashbase-upload-tray");
    await expect(tray.locator('[data-step="gps"]').first()).toContainText("Neuer Versuch");
    const box = (await tray.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    expect(box.y + box.height).toBeLessThanOrEqual(740);
    const body = tray.locator(".dashbase-upload-tray-body");
    expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

    await tray.getByRole("button", { name: "Uploads einklappen" }).click();
    await expect(body).toBeHidden();
    await tray.getByRole("button", { name: "Uploads ausklappen" }).click();
    await expect(body).toBeVisible();

    await tray.locator('[data-focus="dismiss"]').click();
    await expect(tray).toBeHidden();
    const polled = page.waitForResponse("**/api/processing**");
    await page.reload();
    await polled;
    await waitForView(page);
    await expect(tray).toBeHidden();
});

test("a retried recording moves to the processing list and comes back when done", async ({ page }) => {
    const server = await mockProcessing(page, []);
    let isFailed = true;
    await page.route("**/api/assets?*", (route) => {
        if (!isFailed || new URL(route.request().url()).searchParams.get("surface") !== "pending") {
            return route.fallback();
        }
        return route.fulfill({
            json: {
                assets: [
                    {
                        id: ASSET_ID,
                        filename: "2026_0601_120000_F.MP4",
                        status: "failed",
                        byteSize: 1000,
                        hasPoster: false,
                        durationSec: null,
                        error: "timeout",
                    },
                ],
            },
        });
    });
    await page.route(`**/api/assets/${ASSET_ID}/retry`, (route) => {
        isFailed = false;
        server.assets = [recording()];
        return route.fulfill({ json: { asset: { id: ASSET_ID, status: "processing" } } });
    });
    await page.goto(`/en/pending?assets=${ASSET_ID}`);
    await waitForView(page);
    await page.getByRole("button", { name: "Try again" }).first().click();
    await expect(page.locator('#dashbase-upload-tray [data-step="analysis"]')).toBeVisible();
    await expect(page.locator(".dashbase-pending-row")).toHaveCount(0);
    server.assets = [recording({ status: "ready", steps: steps("done", "done", "done", "skipped", "done") })];
    await expect(page.locator(".dashbase-pending-row")).toHaveAttribute("aria-current", "true");
});
