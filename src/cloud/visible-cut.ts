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

/** Maps original-file times onto the visible cut while playback is not being re-trimmed. */
export function playbackDisplay(
    currentSec: number,
    durationSec: number,
    cut: VisibleCut | null,
    exportModeOpen: boolean,
): { currentSec: number; durationSec: number } {
    if (!cut || exportModeOpen) return { currentSec, durationSec };
    const span = cut.endSec - cut.startSec;
    return {
        currentSec: Math.max(0, Math.min(span, currentSec - cut.startSec)),
        durationSec: span,
    };
}
