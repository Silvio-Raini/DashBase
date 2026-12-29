/**
 * Visible duration and GPS clip for a stored library cut.
 * Mirrors `src/cloud/visible-cut.ts`; the API image only ships `server/`.
 */

export interface CutOverlay {
    trimStartSec?: number;
    trimEndSec?: number | null;
}

export interface VisibleCut {
    startSec: number;
    endSec: number;
}

const MIN_CUT_SEC = 0.2;
const EDGE_EPSILON_SEC = 0.05;

/** Reads trim fields from a stored overlay document. */
export function cutOverlay(value: unknown): CutOverlay | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const row = value as { trimStartSec?: unknown; trimEndSec?: unknown };
    const overlay: CutOverlay = {};
    if (typeof row.trimStartSec === "number" && Number.isFinite(row.trimStartSec)) {
        overlay.trimStartSec = row.trimStartSec;
    }
    if (row.trimEndSec === null) overlay.trimEndSec = null;
    else if (typeof row.trimEndSec === "number" && Number.isFinite(row.trimEndSec)) overlay.trimEndSec = row.trimEndSec;
    return overlay;
}

/** The stored cut, or null when the library should show the whole recording. */
export function storedCut(
    durationSec: number | null | undefined,
    overlay: CutOverlay | null | undefined,
): VisibleCut | null {
    const start = overlay?.trimStartSec ?? 0;
    const end = overlay?.trimEndSec;
    if (typeof end !== "number" || !Number.isFinite(end) || end - start < MIN_CUT_SEC) return null;
    if (durationSec != null && start <= EDGE_EPSILON_SEC && end >= durationSec - EDGE_EPSILON_SEC) return null;
    return { startSec: Math.max(0, start), endSec: end };
}

/** Duration the library and playback chrome show for this recording. */
export function visibleDurationSec(asset: { durationSec?: number | null; overlay?: CutOverlay | null }): number | null {
    const cut = storedCut(asset.durationSec, asset.overlay);
    if (cut) return cut.endSec - cut.startSec;
    return asset.durationSec ?? null;
}

/** Track points whose file time sits inside the stored cut. */
export function pointsForVisibleCut<T extends { t?: number }>(points: readonly T[], cut: VisibleCut | null): T[] {
    if (!cut) return [...points];
    return points.filter(
        (point) =>
            typeof point.t === "number" &&
            Number.isFinite(point.t) &&
            point.t >= cut.startSec - EDGE_EPSILON_SEC &&
            point.t <= cut.endSec + EDGE_EPSILON_SEC,
    );
}
