/** Time along a library route, and the editor second that time opens. */

export interface RouteHitPoint {
    lat: number;
    lon: number;
    t?: number;
}

/** A finite GPS second, or null when the point cannot place the video. */
export function usableRouteTime(value: number | undefined): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * File time at `fraction` along the segment from `start` to `end`.
 * Both ends need a time to interpolate; otherwise the nearer end wins when it has one.
 */
export function routeTimeAlongSegment(start: RouteHitPoint, end: RouteHitPoint, fraction: number): number | null {
    const startT = usableRouteTime(start.t);
    const endT = usableRouteTime(end.t);
    const along = Math.max(0, Math.min(1, fraction));
    if (startT != null && endT != null) return startT + (endT - startT) * along;
    if (along < 0.5) return startT ?? endT;
    return endT ?? startT;
}

/** Editor seconds for a file time. The stored cut starts the presented trip at 0. */
export function editorTimeFromRouteHit(fileTimeSec: number | null, cutStartSec: number): number | null {
    if (fileTimeSec == null || !Number.isFinite(fileTimeSec)) return null;
    const start = Number.isFinite(cutStartSec) ? Math.max(0, cutStartSec) : 0;
    return Math.max(0, fileTimeSec - start);
}

/** Library detail path. A missing time keeps the editor at the start. */
export function libraryRouteOpenHash(assetId: string, editorTimeSec: number | null): string {
    const params = new URLSearchParams();
    params.set("assets", assetId);
    if (editorTimeSec != null && Number.isFinite(editorTimeSec)) {
        params.set("t", formatRouteTime(editorTimeSec));
    }
    return `/library?${params.toString()}`;
}

/** Seconds from the library address, or null when the value is missing or unusable. */
export function parseLibraryRouteTime(raw: string | null): number | null {
    if (raw == null || raw.trim() === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

function formatRouteTime(seconds: number): string {
    return String(Math.round(seconds * 1000) / 1000);
}
