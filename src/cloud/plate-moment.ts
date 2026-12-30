// Maps stored plate times, which count from the start of the original file,
// onto the timeline the player shows. A presented cut and split camera
// intervals both live in frame.mediaOffsetSec, so the timeline segments are
// the one source for either.

import type { Channel } from "../parsers/types.js";
import { frameChannels, frameMediaOffset, type Trip, type TripFrame, type VideoCandidate } from "../trips.js";

/** Same slack as plate hover, so a reading on an edge still counts as shown. */
const EDGE_SLACK_SEC = 0.05;

export interface PlateSpan {
    startSec?: number | null;
    endSec?: number | null;
}

export interface PlateMomentSource {
    isSource: (candidate: VideoCandidate) => boolean;
    /** File-time bounds playback is held to while the timeline shows the whole file. */
    window?: { startSec: number; endSec: number } | null;
    /** Length of the original file, when known. */
    fileDurationSec?: number | null;
    /** Camera that keeps the clock in `frame` once `channel` is brought forward. */
    masterFor?: (frame: TripFrame, channel: Channel) => Channel | null;
}

export interface PlateMoment {
    tripIndex: number;
    channel: Channel;
    /** Seconds on the player's timeline. */
    contentSec: number;
}

/** "untimed" has no stored time; "outside" lies beyond the footage on the timeline. */
export type PlateLocation = { kind: "untimed" } | { kind: "outside" } | ({ kind: "located" } & PlateMoment);

export function plateStartSec(span: PlateSpan): number | null {
    const start = span.startSec;
    return typeof start === "number" && Number.isFinite(start) && start >= 0 ? start : null;
}

/** First moment on the timeline at which the reading is visible. */
export function locatePlate(trips: readonly Trip[], span: PlateSpan, source: PlateMomentSource): PlateLocation {
    const start = plateStartSec(span);
    if (start === null) return { kind: "untimed" };
    const end = typeof span.endSec === "number" && Number.isFinite(span.endSec) ? Math.max(start, span.endSec) : start;

    let onEdge: PlateMoment | null = null;
    for (const [tripIndex, trip] of trips.entries()) {
        for (const segment of trip.timeline.segments) {
            const frame = trip.frames[segment.frameIndex];
            if (!frame) continue;
            for (const channel of frameChannels(frame)) {
                const candidate = frame.channels[channel];
                if (!candidate || !source.isSource(candidate)) continue;
                const master = source.masterFor?.(frame, channel) ?? channel;
                // Mirrors resolveSlaveTarget: a following camera runs offset by the drift leads.
                const lead =
                    master === channel
                        ? 0
                        : (frame.channels[master]?.driftLeadSec ?? 0) - (candidate.driftLeadSec ?? 0);
                const origin = frameMediaOffset(frame, channel) + lead;
                let from = origin;
                let to = origin + segment.durationSec;
                if (source.fileDurationSec != null && source.fileDurationSec > 0) {
                    to = Math.min(to, source.fileDurationSec);
                }
                if (source.window) {
                    from = Math.max(from, source.window.startSec);
                    to = Math.min(to, source.window.endSec);
                }
                if (to < from) continue;
                const at = (fileSec: number): PlateMoment => ({
                    tripIndex,
                    channel,
                    contentSec: segment.contentStart + (fileSec - origin),
                });
                if (start >= from && start < to) return { kind: "located", ...at(start) };
                if (start < from && end > from + EDGE_SLACK_SEC) return { kind: "located", ...at(from) };
                if (!onEdge && start >= from - EDGE_SLACK_SEC && start <= to + EDGE_SLACK_SEC) {
                    onEdge = at(Math.min(to, Math.max(from, start)));
                }
            }
        }
    }
    return onEdge ? { kind: "located", ...onEdge } : { kind: "outside" };
}
