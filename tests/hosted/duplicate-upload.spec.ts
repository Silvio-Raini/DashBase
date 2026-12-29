import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { mockApi, waitForView } from "./_api.js";

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|409|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

test("a second upload of the same video stays one pending recording and shows the duplicate message", async ({
    page,
}) => {
    await mockApi(page, true);
    const bytes = Buffer.alloc(64 * 1024);
    let completes = 0;
    let stored = false;
    await page.route("**/api/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const json = (body: unknown, status = 200) =>
            route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
        if (request.method() === "GET" && path === "/api/uploads") return json({ uploads: [] });
        if (request.method() === "POST" && path === "/api/uploads") {
            return json({
                uploadId: stored ? "upload-dup" : "upload-1",
                assetId: stored ? "asset-dup" : "asset-1",
                partSize: 8 * 1024 * 1024,
                partCount: 1,
                filename: "clip-no-gps.mp4",
            });
        }
        if (request.method() === "POST" && path.endsWith("/part-url")) {
            return json({ url: `/api/uploads/${stored ? "upload-dup" : "upload-1"}/bytes` });
        }
        if (request.method() === "PUT") return json({ etag: "etag-1" });
        if (request.method() === "POST" && path.endsWith("/parts")) return json({ ok: true });
        if (request.method() === "POST" && path.endsWith("/complete")) {
            completes += 1;
            if (stored) return json({ error: "duplicate_asset" }, 409);
            stored = true;
            return json({ asset: { id: "asset-1", status: "processing" } });
        }
        if (request.method() === "GET" && path === "/api/assets") {
            if (!stored) return json({ assets: [] });
            return json({
                assets: [
                    {
                        id: "asset-1",
                        filename: "clip-no-gps.mp4",
                        contentType: "video/mp4",
                        byteSize: bytes.length,
                        status: "ready",
                        kind: "original",
                        reviewStatus: "pending",
                        hasPoster: false,
                        hasGps: false,
                        durationSec: 10,
                        recordedAt: "2026-01-01T10:00:00.000Z",
                        channel: null,
                        tripId: null,
                        error: null,
                        overlay: {},
                    },
                ],
            });
        }
        return route.fallback();
    });

    await page.goto("/de/#/library");
    await waitForView(page);
    const picker = page.locator('.library-tools input[type="file"]').first();
    await picker.setInputFiles({ name: "clip-no-gps.mp4", mimeType: "video/mp4", buffer: bytes });
    const tray = page.locator("#dashbase-upload-tray");
    await expect(tray.locator(".dashbase-upload-tray-row")).toHaveAttribute("data-status", "done");
    await picker.setInputFiles({ name: "clip-no-gps.mp4", mimeType: "video/mp4", buffer: bytes });
    await expect(tray.locator('.dashbase-upload-tray-row[data-status="duplicate"]')).toHaveCount(1);
    await expect(tray.getByText("Dieses Video ist schon in deiner Mediathek.")).toBeVisible();
    expect(completes).toBe(2);

    await page.locator('.dashbase-topnav a[href="#/pending"]').click();
    await waitForView(page);
    await expect(page.locator(".dashbase-pending-row")).toHaveCount(1);
    await expect(page.locator(".dashbase-pending-row")).toContainText("clip-no-gps.mp4");
});
