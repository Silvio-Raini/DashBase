// Follows one object or lane across the frames of an analysis by its id.

import type { AnalysisFrame, VideoAnalysis } from "./types.js";

export interface TrackSample<T> {
    t: number;
    item: T;
}

/** Every sample of each id, in time order. `pick` chooses the category, e.g. `(frame) => frame.vehicles`. */
export function tracksOf<T extends { id: string }>(
    analysis: VideoAnalysis,
    pick: (frame: AnalysisFrame) => readonly T[] | undefined,
): Map<string, TrackSample<T>[]> {
    const tracks = new Map<string, TrackSample<T>[]>();
    for (const frame of analysis.frames) {
        for (const item of pick(frame) ?? []) {
            const track = tracks.get(item.id);
            if (track) track.push({ t: frame.t, item });
            else tracks.set(item.id, [{ t: frame.t, item }]);
        }
    }
    return tracks;
}
