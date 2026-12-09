import type { Context } from "hono";
import type { Deps } from "./deps.js";
import { contentDisposition } from "./files.js";
import { parseRange } from "./http.js";
import type { AssetRow } from "./store/types.js";

export interface StreamOptions {
    /** Attachment of the original file. */
    download: boolean;
    /** Serve the lighter playback copy when one exists. A download always gets the original. */
    playback: boolean;
}

/** Streams a stored video with HTTP Range support. */
export async function streamStored(c: Context, deps: Deps, asset: AssetRow, options: StreamOptions): Promise<Response> {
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
