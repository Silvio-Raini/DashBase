import type { Context, Hono } from "hono";
import type { Deps } from "../deps.js";
import { contentDisposition } from "../files.js";
import { jsonError, parseRange } from "../http.js";
import type { AssetRow, CollectionRow } from "../store/types.js";

/** Public gallery and unlisted link playback — no GPS, no owner PII. */
export function registerPublicGallery(app: Hono, deps: Deps): void {
    app.get("/api/public/gallery", async (c) => {
        const [videos, playlists] = await Promise.all([
            deps.store.listPublicGalleryAssets(),
            deps.store.listPublicPlaylists(),
        ]);
        return c.json({
            videos: videos.map(presentPublicVideo),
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
            videos: videos.map(presentPublicVideo),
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
    const range = parseRange(c.req.header("range"), asset.byteSize);
    if (range === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${asset.byteSize}` } });
    }
    const opened = await deps.storage.open(asset.storageKey, range ? `bytes=${range.start}-${range.end}` : undefined);
    const download = forceDownload || c.req.query("download") === "1";
    const headers = new Headers({
        "content-type": asset.contentType,
        "content-length": String(opened.contentLength),
        "accept-ranges": "bytes",
        "content-disposition": contentDisposition(asset.filename, download),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow",
    });
    if (opened.contentRange) headers.set("content-range", opened.contentRange);
    return new Response(opened.body, { status: opened.status, headers });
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
            "cache-control": "private, max-age=3600",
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
