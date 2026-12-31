import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect, type Page, type Route } from "@playwright/test";

import { SAMPLE_NOGPS } from "../e2e/_fixtures.js";

export const ASSET_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
export const CLIP = path.join(SAMPLE_NOGPS, "clip-no-gps.mp4");

export interface MockClipOptions {
    durationSec?: number;
    reviewStatus?: "pending" | "approved";
    overlay?: {
        trimStartSec?: number;
        trimEndSec?: number | null;
        markers?: { offsetSec?: number; text?: string }[];
        events?: { offsetSec: number; kind: "brake"; severity: number }[];
    };
    gpsPoints?: {
        lat: number;
        lon: number;
        t: number;
        speedMps?: number;
        bearingDeg?: number;
        accelXg?: number;
        accelYg?: number;
        accelZg?: number;
    }[];
    hasPoster?: boolean;
}

/** 1×1 JPEG so a poster route can answer without a real recording frame. */
const POSTER_JPEG = Buffer.from(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
    "base64",
);

/** Answers the API with an empty account, or with one ready clip. */
export async function mockApi(
    page: Page,
    isSignedIn: boolean,
    hasClip = false,
    clip = CLIP,
    options: MockClipOptions = {},
): Promise<void> {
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
            reviewStatus: options.reviewStatus ?? "approved",
            hasPoster: options.hasPoster ?? false,
            hasGps: (options.gpsPoints?.length ?? 0) > 0,
            durationSec: options.durationSec ?? 10,
            recordedAt: "2026-01-01T10:00:00.000Z",
            channel: null,
            tripId: null,
            error: null,
            overlay: options.overlay ?? {},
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
                return json(mockSummary(hasClip, asset));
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
                return fulfillVideo(route, clip);
            case `/api/assets/${ASSET_ID}/trim`:
                return json({ asset });
            case `/api/assets/${ASSET_ID}/gps`:
                return json({ points: options.gpsPoints ?? [] });
            case `/api/assets/${ASSET_ID}/plates`:
                return json({ width: 640, height: 360, readings: [] });
            case `/api/assets/${ASSET_ID}/poster`:
                if (!options.hasPoster) return json({ error: "not_found" }, 404);
                return route.fulfill({ status: 200, contentType: "image/jpeg", body: POSTER_JPEG });
            case "/api/projects":
                return json({ projects: [] });
            case "/api/collections":
                return json({ collections: [] });
            case "/api/plates":
                return json({ plates: [] });
            case "/api/upload-limit":
                return json({ limit: 3, isLocal: false });
            case "/api/storage-path":
                return json({ path: "/data", configured: true });
            case "/api/tracks":
                return json({
                    tracks:
                        hasClip && (options.gpsPoints?.length ?? 0) > 0
                            ? [{ assetId: ASSET_ID, filename: asset.filename, points: options.gpsPoints }]
                            : [],
                });
            default:
                return json({});
        }
    });
}

/** Empty-account summary, or one ready clip that matches the hosted mock asset. */
export function mockSummary(
    hasClip: boolean,
    asset: {
        byteSize: number;
        reviewStatus: "pending" | "approved";
        hasGps: boolean;
        durationSec: number | null;
    },
): Record<string, unknown> {
    if (!hasClip) {
        return {
            videos: 0,
            bytes: 0,
            trips: 0,
            favorites: 0,
            recent: [],
            uploaded: 0,
            pending: 0,
            processing: 0,
            failed: 0,
            durationSec: 0,
            averageDurationSec: null,
            distanceM: null,
            withGps: 0,
            playlists: 0,
            routePlaces: { cities: [], countries: [] },
            platePlaces: { cities: [], countries: [] },
        };
    }
    const approved = asset.reviewStatus === "approved";
    const duration = asset.durationSec;
    return {
        videos: approved ? 1 : 0,
        bytes: asset.byteSize,
        trips: 0,
        favorites: 0,
        recent: approved ? [asset] : [],
        uploaded: 1,
        pending: approved ? 0 : 1,
        processing: 0,
        failed: 0,
        durationSec: duration ?? 0,
        averageDurationSec: duration,
        distanceM: asset.hasGps ? 12_400 : null,
        withGps: asset.hasGps ? 1 : 0,
        playlists: 0,
        routePlaces: { cities: [], countries: [] },
        platePlaces: { cities: [], countries: [] },
    };
}

export async function waitForView(page: Page): Promise<void> {
    await expect(page.locator("html")).not.toHaveClass(/is-loading/);
}

/** Cloud open keeps the player covered until stream metadata is ready. */
export async function waitForCloudPlayback(page: Page): Promise<void> {
    await waitForView(page);
    // Stream open can wait up to 20s for metadata; the default expect timeout is 10s.
    await expect(page.locator("#trip-preparation")).toBeHidden({ timeout: 30_000 });
    await expect(page.locator("#player-play")).toBeVisible();
}

/** Serves the clip with Range support, matching the API so the player can seek. */
export async function fulfillVideo(route: Route, clip: string): Promise<void> {
    const size = statSync(clip).size;
    const headers = {
        "content-type": "video/mp4",
        "accept-ranges": "bytes",
        "cache-control": "private, no-store",
    };
    const rangeHeader = route.request().headers().range;
    if (!rangeHeader) {
        await route.fulfill({ status: 200, headers: { ...headers, "content-length": String(size) }, path: clip });
        return;
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
        await route.fulfill({ status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
        return;
    }
    const startRaw = match[1] ?? "";
    const endRaw = match[2] ?? "";
    let start = 0;
    let end = size - 1;
    if (!startRaw && endRaw) {
        start = Math.max(0, size - Number(endRaw));
    } else if (startRaw) {
        start = Number(startRaw);
        if (endRaw) end = Math.min(Number(endRaw), size - 1);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) {
        await route.fulfill({ status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
        return;
    }
    const body = readFileSync(clip).subarray(start, end + 1);
    await route.fulfill({
        status: 206,
        headers: {
            ...headers,
            "content-length": String(body.length),
            "content-range": `bytes ${start}-${end}/${size}`,
        },
        body,
    });
}
