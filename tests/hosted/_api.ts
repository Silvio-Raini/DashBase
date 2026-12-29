import { statSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

import { SAMPLE_NOGPS } from "../e2e/_fixtures.js";

export const ASSET_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
export const CLIP = path.join(SAMPLE_NOGPS, "clip-no-gps.mp4");

/** Answers the API with an empty account, or with one ready clip. */
export async function mockApi(page: Page, isSignedIn: boolean, hasClip = false, clip = CLIP): Promise<void> {
    await page.route("**/api/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const json = (body: unknown, status = 200) =>
            route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
        if (path === "/api/public/gallery") return json({ videos: [], playlists: [] });
        if (!isSignedIn) return json({ error: "unauthorized" }, 401);
        const asset = {
            id: ASSET_ID,
            filename: "clip-no-gps.mp4",
            contentType: "video/mp4",
            byteSize: statSync(clip).size,
            status: "ready",
            kind: "original",
            reviewStatus: "approved",
            hasPoster: false,
            hasGps: false,
            durationSec: 10,
            recordedAt: "2026-01-01T10:00:00.000Z",
            channel: null,
            tripId: null,
            error: null,
        };
        switch (path) {
            case "/api/me":
                return json({
                    id: "user",
                    email: "user@example.test",
                    username: "user",
                    displayName: "User",
                    storageUsedBytes: 0,
                });
            case "/api/me/settings":
                return json({ document: {} });
            case "/api/me/summary":
                return json({ videos: 0, bytes: 0, trips: 0, favorites: 0, recent: [] });
            case "/api/me/passkeys":
                return json({ rpId: null, userHandle: "", passkeys: [] });
            case "/api/me/sessions":
                return json({ sessions: [] });
            case "/api/notifications":
                return json({ notifications: [] });
            case "/api/assets":
                return json({ assets: hasClip ? [asset] : [] });
            case `/api/assets/${ASSET_ID}`:
                return json({ asset });
            case `/api/assets/${ASSET_ID}/channels`:
                return json({ assets: [{ id: ASSET_ID }] });
            case `/api/assets/${ASSET_ID}/content`:
                return route.fulfill({ path: clip, contentType: "video/mp4" });
            case "/api/projects":
                return json({ projects: [] });
            case "/api/collections":
                return json({ collections: [] });
            case "/api/storage-path":
                return json({ path: "/data", configured: true });
            case "/api/tracks":
                return json({ tracks: [] });
            default:
                return json({});
        }
    });
}

export async function waitForView(page: Page): Promise<void> {
    await expect(page.locator("html")).not.toHaveClass(/is-loading/);
}
