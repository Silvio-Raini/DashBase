import type { GpsRecord } from "../parsers/types.js";

/** Overlay range kept on the original file after approve or a later trim. */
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

/** Overview routes follow the saved cut of each library recording. */
export function libraryRouteTracks<T extends { assetId: string; points: { t?: number }[] }>(
    tracks: readonly T[],
    assets: readonly { id: string; durationSec?: number | null; overlay?: CutOverlay | null }[],
): T[] {
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    return tracks.map((track) => {
        const asset = byId.get(track.assetId);
        const cut = asset ? storedCut(asset.durationSec, asset.overlay) : null;
        return { ...track, points: pointsForVisibleCut(track.points, cut) };
    });
}

/** GPS fixes inside the cut, shifted so the cut starts at the trip clock. */
export function recordsForVisibleCut(records: readonly GpsRecord[], startUtc: number, cut: VisibleCut): GpsRecord[] {
    const from = startUtc + cut.startSec;
    const to = startUtc + cut.endSec;
    const next: GpsRecord[] = [];
    for (const record of records) {
        if (record.unixSeconds < from - 0.05 || record.unixSeconds > to + 0.05) continue;
        next.push({ ...record, unixSeconds: record.unixSeconds - cut.startSec });
    }
    return next;
}
