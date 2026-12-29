import type { Page } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { CLIP, mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

/** Holds the next multipart PUT so the tray stays in the uploading state. */
async function stallUpload(page: Page): Promise<() => void> {
    let releaseUpload = (): void => undefined;
    const holdUpload = new Promise<void>((resolve) => {
        releaseUpload = resolve;
    });
    await page.route(/\/api\/uploads/, async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const json = (body: unknown, status = 200) =>
            route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
        if (request.method() === "GET" && path === "/api/uploads") return json({ uploads: [] });
        if (request.method() === "POST" && path === "/api/uploads") {
            return json({
                uploadId: "upload-hold",
                assetId: "asset-hold",
                partSize: 8 * 1024 * 1024,
                partCount: 1,
                filename: "next-clip.mp4",
            });
        }
        if (request.method() === "POST" && path.endsWith("/part-url")) {
            return json({ url: "/api/uploads/upload-hold/bytes" });
        }
        if (request.method() === "PUT") {
            await holdUpload;
            return json({ etag: "etag-1" });
        }
        if (request.method() === "POST" && path.endsWith("/parts")) return json({ ok: true });
        if (request.method() === "POST" && path.endsWith("/complete")) return json({ ok: true });
        return json({});
    });
    return releaseUpload;
}

async function startHeldUpload(page: Page): Promise<void> {
    await page
        .locator('.library-tools input[type="file"]')
        .first()
        .setInputFiles({
            name: "next-clip.mp4",
            mimeType: "video/mp4",
            buffer: Buffer.alloc(64 * 1024),
        });
    const tray = page.locator("#dashbase-upload-tray");
    await expect(tray).toBeVisible();
    await expect(tray.locator(".dashbase-upload-tray-row")).toHaveAttribute("data-status", "uploading");
}

async function expectPlayerReady(page: Page): Promise<void> {
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { state, dom } = window.__everydashcam;
                const video = dom.player;
                return (
                    state.active !== null &&
                    video.currentSrc.includes("/api/assets/") &&
                    video.readyState >= HTMLMediaElement.HAVE_METADATA
                );
            }),
        )
        .toBe(true);
}

test("an approved library recording opens while another upload is still running", async ({ page }) => {
    await mockApi(page, true, true);
    const releaseUpload = await stallUpload(page);
    try {
        await page.goto("/de/#/library");
        await waitForView(page);
        await startHeldUpload(page);

        await page.locator("#dashbase-platform .media-thumb").click();
        await expect(page.locator("#dashbase-library-detail")).toBeVisible();
        await expect(page.getByText("Warte, bis die Uploads fertig sind")).toHaveCount(0);
        await expectPlayerReady(page);
        await expect(page.locator("#trip-preparation")).toBeHidden();

        const tray = page.locator("#dashbase-upload-tray");
        await expect(tray).toBeVisible();
        await expect(tray.locator(".dashbase-upload-tray-row")).toHaveAttribute("data-status", "uploading");
    } finally {
        releaseUpload();
    }
});

test("a pending recording opens for review while another upload is still running", async ({ page }) => {
    await mockApi(page, true, true, CLIP, { reviewStatus: "pending" });
    const releaseUpload = await stallUpload(page);
    try {
        await page.goto("/de/#/library");
        await waitForView(page);
        await startHeldUpload(page);

        await page.locator('.dashbase-topnav a[href="#/pending"]').click();
        await waitForView(page);
        await expect(page.getByText("Warte, bis die Uploads fertig sind")).toHaveCount(0);
        await expectPlayerReady(page);
        await expect(page.locator("#trip-preparation")).toBeHidden();
        await expect(page.locator("#player-export")).toBeEnabled();
        await expect(page.locator("#player-export")).toHaveAccessibleName("Freischalten");

        const tray = page.locator("#dashbase-upload-tray");
        await expect(tray).toBeVisible();
        await expect(tray.locator(".dashbase-upload-tray-row")).toHaveAttribute("data-status", "uploading");
    } finally {
        releaseUpload();
    }
});
