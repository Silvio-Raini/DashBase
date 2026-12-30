import type { Locator, Page } from "@playwright/test";

import { DESKTOP, expect, MOBILE, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { mockApi, waitForView } from "./_api.js";

const STEPS = ["probe", "poster", "gps", "playback", "plates"];
const FILE_SIZE = 1000;

interface TrayProbe {
    /** Reports upload progress of the held part, as a share of its bytes. */
    report: (ratio: number) => void;
    body: Element | null;
    row: Element | null;
    spin: Animation | null;
}

declare global {
    interface Window {
        trayProbe: TrayProbe;
    }
}

test.use({
    reducedMotion: "no-preference",
    tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/],
});

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
    // Routed uploads deliver no intermediate progress, so the test reports it.
    await page.addInitScript(() => {
        let held: XMLHttpRequest | null = null;
        const send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (body) {
            held = this;
            send.call(this, body);
        };
        window.trayProbe = {
            report: (ratio) => {
                const event = new ProgressEvent("progress", {
                    lengthComputable: true,
                    loaded: Math.round(ratio * 1000),
                    total: 1000,
                });
                held?.upload.dispatchEvent(event);
            },
            body: null,
            row: null,
            spin: null,
        };
    });
});

function steps(...states: string[]) {
    return STEPS.map((step, index) => ({ step, state: states[index] ?? "waiting" }));
}

function fileName(index: number): string {
    return `clip-${String(index).padStart(2, "0")}.mp4`;
}

function fileId(index: number): string {
    return fileName(index).replace(".mp4", "");
}

/** Lets the first uploads through and holds every later one until released. */
async function mockQueue(page: Page, passing: number) {
    const assets: { id: string; filename: string; steps: { step: string; state: string }[] }[] = [];
    const allowed = new Set(Array.from({ length: passing }, (_, index) => fileId(index)));
    const held = new Map<string, () => void>();
    await mockApi(page, true);
    await page.route("**/api/processing**", (route) =>
        route.fulfill({
            json: {
                assets: assets.map((asset) => ({
                    ...asset,
                    byteSize: FILE_SIZE,
                    status: "processing",
                    channel: null,
                    group: asset.id,
                    waitingFor: null,
                })),
            },
        }),
    );
    await page.route("**/api/uploads**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "GET") return route.fulfill({ json: { uploads: [] } });
        if (path === "/api/uploads") {
            const { filename } = request.postDataJSON() as { filename: string };
            const id = filename.replace(".mp4", "");
            return route.fulfill({
                json: { uploadId: id, assetId: id, partSize: 8 * 1024 * 1024, partCount: 1, filename },
            });
        }
        const id = path.split("/")[3]!;
        if (path.endsWith("/part-url")) return route.fulfill({ json: { url: `/api/uploads/${id}/bytes` } });
        if (request.method() === "PUT") {
            if (!allowed.has(id)) await new Promise<void>((resolve) => held.set(id, resolve));
            held.delete(id);
            return route.fulfill({ json: { etag: "etag-1" } });
        }
        if (path.endsWith("/complete")) {
            assets.push({ id, filename: `${id}.mp4`, steps: steps("done", "running", "waiting", "running") });
        }
        return route.fulfill({ json: { ok: true } });
    });
    return {
        assets,
        isHolding: (index: number) => held.has(fileId(index)),
        finish: (index: number) => held.get(fileId(index))?.(),
    };
}

async function enqueue(page: Page, from: number, count: number): Promise<void> {
    await page
        .locator('.library-tools input[type="file"]')
        .first()
        .setInputFiles(
            Array.from({ length: count }, (_, index) => ({
                name: fileName(from + index),
                mimeType: "video/mp4",
                buffer: Buffer.alloc(FILE_SIZE),
            })),
        );
}

function rowOf(tray: Locator, index: number): Locator {
    return tray.locator(".dashbase-upload-tray-row").filter({ hasText: fileName(index) });
}

async function reportProgress(page: Page, tray: Locator, percent: number): Promise<void> {
    await page.evaluate((ratio) => window.trayProbe.report(ratio), percent / 100);
    // Only the upload that started last reports this progress.
    await expect(tray.locator(".dashbase-upload-tray-meta", { hasText: new RegExp(`^${percent}%$`) })).toHaveCount(1);
}

async function startQueue(page: Page) {
    const queue = await mockQueue(page, 2);
    await page.goto("/en/library");
    await waitForView(page);
    await enqueue(page, 0, 30);
    const tray = page.locator("#dashbase-upload-tray");
    await expect(tray.locator(".dashbase-upload-tray-row")).toHaveCount(30);
    await expect(rowOf(tray, 2)).toHaveAttribute("data-status", "uploading");
    await expect(tray.locator('[data-state="running"]')).toHaveCount(4);
    await expect.poll(() => [2, 3, 4, 5, 6].every(queue.isHolding)).toBe(true);
    return { queue, tray, body: tray.locator(".dashbase-upload-tray-body") };
}

async function remember(body: Locator): Promise<void> {
    await body.evaluate((node) => {
        const probe = window.trayProbe;
        probe.body = node;
        probe.row = node.querySelectorAll(".dashbase-upload-tray-row")[15] ?? null;
        probe.spin = node.querySelector('[data-step="playback"][data-state="running"] svg')?.getAnimations()[0] ?? null;
    });
}

/** The list, its rows and the running spinner are still the remembered ones. */
async function expectSameNodes(page: Page, label: string): Promise<void> {
    const state = await page.evaluate(() => {
        const { body, row, spin } = window.trayProbe;
        return {
            isBodyKept: body?.isConnected ?? false,
            isRowKept: row?.isConnected ?? false,
            isSpinRunning: spin?.playState === "running",
        };
    });
    expect(state, label).toEqual({ isBodyKept: true, isRowKept: true, isSpinRunning: true });
}

const scrollTop = (body: Locator) => body.evaluate((node) => node.scrollTop);

/** Distance of a row from the top edge of the list. */
function offsetIn(row: Locator): Promise<number> {
    return row.evaluate((node) => node.getBoundingClientRect().top - node.parentElement!.getBoundingClientRect().top);
}

async function settle(body: Locator): Promise<number> {
    let last = -1;
    await expect
        .poll(async () => {
            const now = await scrollTop(body);
            const isSettled = now === last;
            last = now;
            return isSettled;
        })
        .toBe(true);
    return last;
}

async function center(body: Locator): Promise<{ x: number; y: number }> {
    const box = (await body.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Follows a header link even where a narrow header hides it. */
async function openPage(page: Page, href: string): Promise<void> {
    await page.locator(`.dashbase-topnav a[href="${href}"]`).evaluate((link) => {
        if (link instanceof HTMLElement) link.click();
    });
    await expect(page).toHaveURL(href);
}

async function expectStableWhileGrowing(
    page: Page,
    { queue, tray, body }: Awaited<ReturnType<typeof startQueue>>,
): Promise<void> {
    await body.evaluate((node) => {
        // Browsers without scroll anchoring rely on the tray alone.
        node.style.setProperty("overflow-anchor", "none");
        node.scrollTop = 700;
    });
    const watched = rowOf(tray, 15);
    const before = await offsetIn(watched);
    await remember(body);

    await reportProgress(page, tray, 90);
    await expectSameNodes(page, "progress update");

    queue.assets.find((asset) => asset.id === fileId(0))!.steps = steps("done", "done", "waiting", "running");
    await expect(rowOf(tray, 0).locator('[data-step="poster"]')).toHaveAttribute("data-state", "done");
    await expectSameNodes(page, "processing update");

    // The next recording opens its steps above the visible rows.
    queue.finish(2);
    await expect(rowOf(tray, 2).locator(".dashbase-processing-steps")).toHaveCount(1);
    await expectSameNodes(page, "finished upload");
    expect(Math.abs((await offsetIn(watched)) - before), "row stays put after an upload").toBeLessThanOrEqual(1);

    await enqueue(page, 30, 5);
    await expect(tray.locator(".dashbase-upload-tray-row")).toHaveCount(35);
    await expectSameNodes(page, "longer queue");
    expect(Math.abs((await offsetIn(watched)) - before), "row stays put in a longer queue").toBeLessThanOrEqual(1);

    // Route changes run one after another, so the return proves the first has finished.
    const picker = page.locator('.library-tools input[type="file"]');
    await openPage(page, "/en/playlists");
    await expect(picker).toHaveCount(0);
    await openPage(page, "/en/library");
    await expect(picker.first()).toBeAttached();
    await expectSameNodes(page, "page switch");
    expect(Math.abs((await offsetIn(watched)) - before), "row stays put after a page switch").toBeLessThanOrEqual(1);
}

test.describe("desktop", () => {
    test.use({ viewport: DESKTOP });

    test("the upload list keeps scrolling and its spinners keep turning during uploads", async ({ page }) => {
        const started = await startQueue(page);
        const { tray, body } = started;
        await remember(body);

        const { x, y } = await center(body);
        await page.mouse.move(x, y);
        for (let tick = 1; tick <= 10; tick += 1) {
            await page.mouse.wheel(0, 30);
            await reportProgress(page, tray, tick * 5);
        }
        await expect.poll(() => scrollTop(body)).toBeGreaterThanOrEqual(290);
        const wheeled = await settle(body);

        await page.mouse.click(x, y);
        await page.keyboard.press("ArrowDown");
        await reportProgress(page, tray, 60);
        await page.keyboard.press("ArrowDown");
        await expect.poll(() => scrollTop(body)).toBeGreaterThan(wheeled + 60);
        await expectSameNodes(page, "scrolling");
        await settle(body);

        await expectStableWhileGrowing(page, started);
    });
});

test.describe("phone", () => {
    test.use({ viewport: MOBILE, hasTouch: true, isMobile: true });

    test("a swipe through the upload list survives progress updates", async ({ page }) => {
        const started = await startQueue(page);
        const { tray, body } = started;
        await remember(body);

        const touch = await page.context().newCDPSession(page);
        const { x, y } = await center(body);
        const start = y + 120;
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: start, id: 1 }] });
        for (let tick = 1; tick <= 12; tick += 1) {
            await touch.send("Input.dispatchTouchEvent", {
                type: "touchMove",
                touchPoints: [{ x, y: start - tick * 20, id: 1 }],
            });
            await reportProgress(page, tray, tick * 5);
        }
        await expect.poll(() => scrollTop(body)).toBeGreaterThan(180);
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expectSameNodes(page, "swipe");
        await settle(body);

        await expectStableWhileGrowing(page, started);
    });
});
