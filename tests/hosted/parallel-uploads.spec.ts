import type { Locator, Page } from "@playwright/test";

import { DESKTOP, expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { mockApi, waitForView } from "./_api.js";

declare global {
    interface Window {
        /** Reports progress of the held part of one upload, as a share of its bytes. */
        reportUploadProgress: (id: string, ratio: number) => void;
    }
}

test.use({
    viewport: DESKTOP,
    tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|409|415|503)/],
});

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
    // Routed uploads deliver no intermediate progress, so the test reports it.
    await page.addInitScript(() => {
        const requests = new Map<string, XMLHttpRequest>();
        const open = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL) {
            const id = new URL(url, location.href).pathname.split("/")[3];
            if (id) requests.set(id, this);
            open.call(this, method, url, true);
        } as typeof open;
        window.reportUploadProgress = (id, ratio) => {
            const event = new ProgressEvent("progress", {
                lengthComputable: true,
                loaded: Math.round(ratio * 1000),
                total: 1000,
            });
            requests.get(id)?.upload.dispatchEvent(event);
        };
    });
});

interface Completion {
    id: string;
    batchId: string;
    expected: string[];
}

/** Holds every part until the test lets its upload finish. */
async function mockUploads(page: Page) {
    const held = new Map<string, () => void>();
    const server = {
        created: [] as string[],
        resumed: [] as string[],
        completed: [] as Completion[],
        announced: [] as string[][],
        open: [] as { uploadId: string; filename: string }[],
        /** Status answered for an upload's creation or completion. */
        refuse: new Map<string, number>(),
        duplicates: new Set<string>(),
        held: () => [...held.keys()].sort(),
        finish: (...ids: string[]) => {
            for (const id of ids) held.get(id)?.();
        },
    };
    let count = 0;
    await mockApi(page, true);
    await page.route("**/api/upload-batches/*", (route) => {
        server.announced.push((route.request().postDataJSON() as { expected: string[] }).expected);
        return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/uploads**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "GET") {
            const uploads = server.open.map((row) => ({
                ...row,
                assetId: row.uploadId,
                byteSize: 1000,
                partSize: 8 * 1024 * 1024,
                receivedParts: [],
            }));
            return route.fulfill({ json: { uploads } });
        }
        if (path === "/api/uploads") {
            const { filename } = request.postDataJSON() as { filename: string };
            const stem = filename.split(".")[0]!;
            const status = server.refuse.get(stem);
            if (status) return route.fulfill({ status, json: { error: "unsupported_type" } });
            count += 1;
            const id = server.created.includes(stem) ? `${stem}-${count}` : stem;
            server.created.push(id);
            return route.fulfill({
                json: { uploadId: id, assetId: id, partSize: 8 * 1024 * 1024, partCount: 1, filename },
            });
        }
        const id = path.split("/")[3]!;
        if (path.endsWith("/part-url")) {
            if (server.open.some((row) => row.uploadId === id)) server.resumed.push(id);
            return route.fulfill({ json: { url: `/api/uploads/${id}/bytes` } });
        }
        if (request.method() === "PUT") {
            await new Promise<void>((resolve) => held.set(id, resolve));
            held.delete(id);
            return route.fulfill({ json: { etag: "etag-1" } });
        }
        if (path.endsWith("/complete")) {
            server.completed.push({ id, ...(request.postDataJSON() as Omit<Completion, "id">) });
            if (server.duplicates.has(id)) return route.fulfill({ status: 409, json: { error: "duplicate_asset" } });
        }
        return route.fulfill({ json: { ok: true } });
    });
    return server;
}

async function openLibrary(page: Page): Promise<Locator> {
    await page.goto("/en/library");
    await waitForView(page);
    return page.locator("#dashbase-upload-tray");
}

async function enqueue(page: Page, names: string[]): Promise<void> {
    await page
        .locator('.library-tools input[type="file"]')
        .first()
        .setInputFiles(
            names.map((name) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.alloc(1000) })),
        );
}

function rowOf(tray: Locator, name: string): Locator {
    return tray.locator(".dashbase-upload-tray-row").filter({ hasText: name });
}

const clips = (count: number) => Array.from({ length: count }, (_, index) => `clip${index + 1}`);

test("five uploads run at once, each with its own progress", async ({ page }) => {
    const server = await mockUploads(page);
    const tray = await openLibrary(page);
    const ids = clips(7);
    await enqueue(
        page,
        ids.map((id) => `${id}.mp4`),
    );
    await expect.poll(server.held).toEqual(ids.slice(0, 5));
    await expect(tray.locator('[data-status="uploading"]')).toHaveCount(5);
    await expect(tray.locator('[data-status="queued"]')).toHaveCount(2);
    const title = tray.locator(".dashbase-upload-tray-head strong");
    await expect(title).toHaveText("Uploading: 0 of 7 done");

    await page.evaluate(
        (running) => {
            running.forEach((id, index) => {
                window.reportUploadProgress(id, (index + 1) / 10);
            });
        },
        ids.slice(0, 5),
    );
    await expect(tray.locator('[data-status="uploading"] .dashbase-upload-tray-meta')).toHaveText([
        "10%",
        "20%",
        "30%",
        "40%",
        "50%",
    ]);

    server.finish("clip3");
    await expect(title).toHaveText("Uploading: 1 of 7 done");
    await expect.poll(server.held).toEqual(["clip1", "clip2", "clip4", "clip5", "clip6"]);
    expect(server.completed[0]?.expected, "uploads in flight are still expected").toEqual([
        "clip1.mp4",
        "clip2.mp4",
        "clip4.mp4",
        "clip5.mp4",
        "clip6.mp4",
        "clip7.mp4",
    ]);

    await expect
        .poll(() => {
            server.finish(...server.held());
            return server.completed.length;
        })
        .toBe(7);
    expect(new Set(server.completed.map((done) => done.batchId)).size, "one batch").toBe(1);
    await expect.poll(() => server.announced.at(-1)).toEqual([]);
});

test("recordings wait until every GPS file has finished", async ({ page }) => {
    const server = await mockUploads(page);
    const tray = await openLibrary(page);
    await enqueue(page, ["clip1.mp4", "track1.gpx", "clip2.mp4", "track2.nmea"]);
    await expect.poll(server.held).toEqual(["track1", "track2"]);
    server.finish("track1");
    await expect(rowOf(tray, "track1.gpx")).toHaveAttribute("data-status", "done");
    expect(server.created.sort()).toEqual(["track1", "track2"]);
    server.finish("track2");
    await expect.poll(server.held).toEqual(["clip1", "clip2"]);
});

test("a failed or duplicate file leaves the others running and can be retried", async ({ page }) => {
    const server = await mockUploads(page);
    server.refuse.set("clip1", 415);
    server.refuse.set("clip2", 503);
    server.duplicates.add("clip3");
    const tray = await openLibrary(page);
    const ids = clips(7);
    await enqueue(
        page,
        ids.map((id) => `${id}.mp4`),
    );
    await expect(rowOf(tray, "clip1.mp4")).toHaveAttribute("data-status", "failed");
    await expect.poll(server.held).toEqual(["clip3", "clip4", "clip5", "clip6"]);

    server.refuse.clear();
    await expect.poll(server.held, "a passing failure is retried").toContain("clip2");
    server.finish("clip3");
    await expect(rowOf(tray, "clip3.mp4")).toHaveAttribute("data-status", "duplicate");
    await expect
        .poll(() => server.announced.at(-1), "the server stops waiting for the duplicate")
        .toEqual(["clip2.mp4", "clip4.mp4", "clip5.mp4", "clip6.mp4", "clip7.mp4"]);

    await rowOf(tray, "clip1.mp4").getByRole("button", { name: "Retry" }).click();
    await expect
        .poll(() => {
            server.finish(...server.held());
            return server.completed.length;
        })
        .toBe(7);
    await expect(tray.locator('[data-status="done"]')).toHaveCount(6);
});

test("two files of the same name and size do not resume the same upload", async ({ page }) => {
    const server = await mockUploads(page);
    server.open.push({ uploadId: "left-over", filename: "clip1.mp4" });
    await openLibrary(page);
    await enqueue(page, ["clip1.mp4", "clip1.mp4"]);
    await expect.poll(server.held).toEqual(["clip1", "left-over"]);
    expect(server.resumed).toEqual(["left-over"]);
});

test("cancelling the storage location dialog stops every upload that asked", async ({ page }) => {
    const server = await mockUploads(page);
    let checks = 0;
    let allowedChecks = Number.POSITIVE_INFINITY;
    await page.route("**/api/storage-path", (route) => {
        checks += 1;
        const isConfigured = checks <= allowedChecks;
        return route.fulfill({ json: { path: isConfigured ? "/data" : null, configured: isConfigured } });
    });
    const tray = await openLibrary(page);
    allowedChecks = checks + 1;
    await enqueue(page, ["clip1.mp4", "clip2.mp4", "clip3.mp4"]);
    const dialog = page.getByRole("dialog", { name: "Choose storage location" });
    await expect(dialog).toHaveCount(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(tray.locator('[data-status="failed"]')).toHaveCount(3);
    await expect(dialog).toHaveCount(0);
    expect(server.created).toEqual([]);
});

async function mockLimit(page: Page, limit: number, isLocal: boolean, protocol: string): Promise<void> {
    await page.route("**/api/upload-limit", (route) => route.fulfill({ json: { limit, isLocal } }));
    // The test server speaks HTTP/1.1.
    await page.addInitScript((value) => {
        Object.defineProperty(PerformanceResourceTiming.prototype, "nextHopProtocol", { get: () => value });
    }, protocol);
}

test("a local connection runs more uploads at once and says so", async ({ page }) => {
    const server = await mockUploads(page);
    await mockLimit(page, 8, true, "h2");
    const tray = await openLibrary(page);
    const ids = clips(9);
    await enqueue(
        page,
        ids.map((id) => `${id}.mp4`),
    );
    await expect.poll(() => server.held().length).toBe(8);
    await expect(tray.locator('[data-status="queued"]')).toHaveCount(1);
    const local = tray.locator(".dashbase-upload-tray-local");
    await expect(local).toHaveText("Local");
    await expect(local).toBeVisible();
    await expect
        .poll(() => {
            server.finish(...server.held());
            return server.completed.length;
        })
        .toBe(9);
    await expect(local).toBeHidden();
});

test("a remote connection keeps five uploads and shows no marker", async ({ page }) => {
    const server = await mockUploads(page);
    await mockLimit(page, 5, false, "h2");
    const tray = await openLibrary(page);
    await enqueue(
        page,
        clips(7).map((id) => `${id}.mp4`),
    );
    await expect.poll(() => server.held().length).toBe(5);
    await expect(tray.locator('[data-status="queued"]')).toHaveCount(2);
    await expect(tray.locator(".dashbase-upload-tray-local")).toBeHidden();
});

test("a local connection over HTTP/1.1 keeps five uploads", async ({ page }) => {
    const server = await mockUploads(page);
    await mockLimit(page, 8, true, "http/1.1");
    const tray = await openLibrary(page);
    await enqueue(
        page,
        clips(7).map((id) => `${id}.mp4`),
    );
    await expect.poll(() => server.held().length).toBe(5);
    await expect(tray.locator('[data-status="queued"]')).toHaveCount(2);
    await expect(tray.locator(".dashbase-upload-tray-local")).toBeVisible();
});
