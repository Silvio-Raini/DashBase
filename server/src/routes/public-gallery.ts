import type { Context, Hono } from "hono";
import { collapseCaptureGroups } from "../capture-groups.js";
import type { Deps } from "../deps.js";
import { jsonError } from "../http.js";
import { presentPlaybackPlates, requestRegionLanguage } from "../plates/catalog.js";
import type { AssetRow, CollectionRow } from "../store/types.js";
import { streamStored } from "../stream-response.js";

/** Public gallery and unlisted link playback — no GPS, no owner PII. */
export function registerPublicGallery(app: Hono, deps: Deps): void {
    app.get("/api/public/gallery", async (c) => {
        const [videos, playlists] = await Promise.all([
            deps.store.listPublicGalleryAssets(),
            deps.store.listPublicPlaylists(),
        ]);
        return c.json({
            videos: collapseCaptureGroups(videos).map(presentPublicVideo),
            playlists: playlists.map(presentPublicPlaylist),
        });
    });

    app.get("/api/public/videos/:id", async (c) => {
        const asset = await publicVideo(deps, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        return c.json({ video: presentPublicVideo(asset) });
    });

    app.get("/api/public/videos/:id/content", async (c) => streamPublicVideo(c, deps, false));
    app.get("/api/public/videos/:id/poster", async (c) => streamPublicPoster(c, deps));
    app.get("/api/public/videos/:id/plates", async (c) => {
        const asset = await publicVideo(deps, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const readings = await deps.store.listPlateReadings(asset.userId, asset.id);
        return c.json(presentPlaybackPlates(asset, readings, requestRegionLanguage(c.req)));
    });

    app.get("/api/public/playlists", async (c) => {
        const playlists = await deps.store.listPublicPlaylists();
        return c.json({ playlists: playlists.map(presentPublicPlaylist) });
    });

    app.get("/api/public/playlists/:id", async (c) => {
        const playlist = await deps.store.getCollectionById(c.req.param("id"));
        if (!playlist || (playlist.visibility !== "public" && playlist.visibility !== "unlisted")) {
            return jsonError(c, 404, "not_found");
        }
        const videos = await deps.store.listPublicPlaylistAssets(playlist.id);
        return c.json({
            playlist: presentPublicPlaylist(playlist),
            videos: collapseCaptureGroups(videos).map(presentPublicVideo),
        });
    });
}

async function publicVideo(deps: Deps, id: string): Promise<AssetRow | null> {
    const asset = await deps.store.getAssetById(id);
    if (!asset) return null;
    if (asset.visibility !== "public" && asset.visibility !== "unlisted") return null;
    if (asset.status !== "ready" || asset.reviewStatus !== "approved") return null;
    if (!asset.contentType.startsWith("video/")) return null;
    return asset;
}

async function streamPublicVideo(c: Context, deps: Deps, forceDownload: boolean): Promise<Response> {
    const asset = await publicVideo(deps, c.req.param("id") ?? "");
    if (!asset) return jsonError(c, 404, "not_found");
    return streamStored(c, deps, asset, {
        download: forceDownload || c.req.query("download") === "1",
        playback: true,
    });
}

async function streamPublicPoster(c: Context, deps: Deps): Promise<Response> {
    const asset = await publicVideo(deps, c.req.param("id") ?? "");
    if (!asset?.posterStorageKey) return jsonError(c, 404, "not_found");
    const opened = await deps.storage.open(asset.posterStorageKey);
    return new Response(opened.body, {
        status: 200,
        headers: {
            "content-type": "image/jpeg",
            "content-length": String(opened.contentLength),
            "cache-control": "private, no-cache",
            "x-content-type-options": "nosniff",
            "x-robots-tag": "noindex, nofollow",
        },
    });
}

function presentPublicVideo(asset: AssetRow) {
    return {
        id: asset.id,
        title: publicTitle(asset.description) || asset.filename,
        description: publicBody(asset.description),
        filename: asset.filename,
        contentType: asset.contentType,
        byteSize: asset.byteSize,
        durationSec: asset.durationSec,
        trimStartSec: trimBound(asset, "trimStartSec"),
        trimEndSec: trimBound(asset, "trimEndSec"),
        recordedAt: asset.recordedAt,
        hasPoster: Boolean(asset.posterStorageKey),
        visibility: asset.visibility,
    };
}

function presentPublicPlaylist(playlist: CollectionRow) {
    return {
        id: playlist.id,
        name: playlist.name,
        visibility: playlist.visibility,
        createdAt: playlist.createdAt,
    };
}

function trimBound(asset: AssetRow, key: "trimStartSec" | "trimEndSec"): number | null {
    const overlay = asset.overlay;
    if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) return null;
    const value = (overlay as Record<string, unknown>)[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function publicTitle(description: string): string {
    const text = description.trim();
    if (!text) return "";
    const split = text.indexOf("\n\n");
    return (split >= 0 ? text.slice(0, split) : text).trim();
}

function publicBody(description: string): string {
    const text = description.trim();
    if (!text) return "";
    const split = text.indexOf("\n\n");
    return split >= 0 ? text.slice(split + 2).trim() : "";
}
