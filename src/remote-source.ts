// Cloud review plays recordings straight from the API by HTTP Range instead of
// a downloaded copy. Such a recording is represented by an empty placeholder
// File (identity only - the player, regroup and caches key on File identity);
// this registry maps it to its stream URL and real byte size. Any code that
// would read the bytes of a registered File must check isRemoteSource first.

import type { Trip } from "./trips.js";

interface RemoteSource {
    url: string;
    byteSize: number;
    originalUrl: string;
}

const sources = new WeakMap<File, RemoteSource>();

/** Creates the placeholder File for a streamed recording and registers its URL. */
export function createRemoteSourceFile(input: {
    filename: string;
    url: string;
    byteSize: number;
    /** Where the full-quality recording is, when `url` streams a lighter copy of it. */
    originalUrl?: string;
    contentType?: string;
    lastModified?: number;
}): File {
    const file = new File([], input.filename, {
        type: input.contentType || "video/mp4",
        lastModified: input.lastModified ?? 0,
    });
    sources.set(file, { url: input.url, byteSize: input.byteSize, originalUrl: input.originalUrl ?? input.url });
    return file;
}

export function isRemoteSource(file: File): boolean {
    return sources.has(file);
}

export function remoteSourceUrl(file: File): string | null {
    return sources.get(file)?.url ?? null;
}

/** Full-quality recording behind a placeholder; equals remoteSourceUrl without a lighter copy. */
export function remoteOriginalUrl(file: File): string | null {
    return sources.get(file)?.originalUrl ?? null;
}

/** Real recording size: the placeholder File of a streamed recording is empty. */
export function sourceByteSize(file: File): number {
    return sources.get(file)?.byteSize ?? file.size;
}

/** True when any recording of the trip streams from the API (no local bytes). */
export function tripHasRemoteSources(trip: Trip): boolean {
    for (const frame of trip.frames) {
        for (const candidate of Object.values(frame.channels)) {
            if (candidate && sources.has(candidate.file)) return true;
        }
    }
    return false;
}
