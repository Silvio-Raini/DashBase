import { storedCut, type VisibleCut } from "./visible-cut.js";

/** Saved cut the public and share players present as the whole recording. */
export function playbackCut(
    durationSec: number | null | undefined,
    trimStartSec: number | null | undefined,
    trimEndSec: number | null | undefined,
): VisibleCut | null {
    return storedCut(durationSec, {
        trimStartSec: typeof trimStartSec === "number" ? trimStartSec : undefined,
        trimEndSec,
    });
}

/** Length the public chrome shows: the cut, or the file when no cut is stored. */
export function playbackDurationSec(fileDurationSec: number, cut: VisibleCut | null): number {
    if (cut) return Math.max(0, cut.endSec - cut.startSec);
    return Math.max(0, fileDurationSec);
}

/** File time mapped onto the cut clock, with 0 at the cut start. */
export function displayTimeSec(fileTimeSec: number, cut: VisibleCut | null): number {
    if (!cut) return Math.max(0, fileTimeSec);
    return Math.min(cut.endSec - cut.startSec, Math.max(0, fileTimeSec - cut.startSec));
}

/** Cut-clock time mapped back onto the file, clamped to the playable window. */
export function fileTimeSec(displaySec: number, cut: VisibleCut | null, fileDurationSec: number): number {
    if (!cut) return Math.min(Math.max(0, fileDurationSec), Math.max(0, displaySec));
    return Math.min(cut.endSec, Math.max(cut.startSec, cut.startSec + displaySec));
}

/** Keeps a file time inside the saved cut. Uncut playback only rejects negatives. */
export function clampFileTimeSec(fileTimeSec: number, cut: VisibleCut | null, fileDurationSec: number): number {
    if (!cut) {
        if (!Number.isFinite(fileDurationSec) || fileDurationSec <= 0) return Math.max(0, fileTimeSec);
        return Math.min(fileDurationSec, Math.max(0, fileTimeSec));
    }
    if (fileTimeSec < cut.startSec) return cut.startSec;
    if (fileTimeSec > cut.endSec) return cut.endSec;
    return fileTimeSec;
}
