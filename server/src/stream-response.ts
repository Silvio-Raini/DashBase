import type { Context } from "hono";
import type { Deps } from "./deps.js";
import { contentDisposition } from "./files.js";
import { parseRange } from "./http.js";
import type { AssetRow } from "./store/types.js";
import { streamCopyRange } from "./trim.js";

export interface StreamOptions {
    /** Attachment of the original file. */
    download: boolean;
    /** Serve the lighter playback copy when one exists. A download always gets the original. */
    playback: boolean;
}

/** Streams a stored video with HTTP Range support. */
export async function streamStored(c: Context, deps: Deps, asset: AssetRow, options: StreamOptions): Promise<Response> {
    const cut = options.download ? approvedCut(asset) : null;
    if (cut) {
        const cutResponse = await streamApprovedCut(deps, asset, cut);
        if (cutResponse) return cutResponse;
    }
    const usePlayback = options.playback && !options.download && asset.playbackStorageKey && asset.playbackByteSize;
    const source = usePlayback
        ? { key: asset.playbackStorageKey as string, size: asset.playbackByteSize as number, type: "video/mp4" }
        : { key: asset.storageKey, size: asset.byteSize, type: asset.contentType };
    const range = parseRange(c.req.header("range"), source.size);
    if (range === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${source.size}` } });
    }
    const opened = await deps.storage.open(source.key, range ? `bytes=${range.start}-${range.end}` : undefined);
    const headers = new Headers({
        "content-type": source.type,
        "content-length": String(opened.contentLength),
        "accept-ranges": "bytes",
        "content-disposition": contentDisposition(asset.filename, options.download),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow",
    });
    if (opened.contentRange) headers.set("content-range", opened.contentRange);
    return new Response(opened.body, { status: opened.status, headers });
}

interface ApprovedCut {
    start: number;
    end: number;
}

/** A stored cut shorter than the file. Absent when the whole recording is approved. */
function approvedCut(asset: AssetRow): ApprovedCut | null {
    const overlay = asset.overlay;
    if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) return null;
    const row = overlay as { trimStartSec?: unknown; trimEndSec?: unknown };
    const start = typeof row.trimStartSec === "number" ? row.trimStartSec : 0;
    const end = typeof row.trimEndSec === "number" ? row.trimEndSec : null;
    if (end == null || end - start < 0.2) return null;
    const duration = asset.durationSec;
    if (duration != null && start <= 0.05 && end >= duration - 0.05) return null;
    return { start, end };
}

/** Stream-copies the approved range once and reuses that file. A failed copy falls back to the whole file. */
async function streamApprovedCut(deps: Deps, asset: AssetRow, cut: ApprovedCut): Promise<Response | null> {
    const key = `${asset.storageKey}.cut-${cut.start.toFixed(3)}-${cut.end.toFixed(3)}.mp4`;
    try {
        if (!(await deps.storage.head(key))) {
            await streamCopyRange(deps, asset.storageKey, key, cut.start, cut.end);
        }
        const opened = await deps.storage.open(key);
        const headers = new Headers({
            "content-type": "video/mp4",
            "content-length": String(opened.contentLength),
            "content-disposition": contentDisposition(asset.filename, true),
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "x-robots-tag": "noindex, nofollow",
        });
        return new Response(opened.body, { status: 200, headers });
    } catch (err: unknown) {
        console.error("approved cut download failed", asset.id, err instanceof Error ? err.message : "error");
        return null;
    }
}
