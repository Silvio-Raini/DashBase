// Display-only continuation of telemetry over a short tail at the video end.
// GPS usually logs once a second, so its last sample often falls just before
// the footage stops. The timeline and the playhead readout carry that last
// value to the end; the records themselves stay untouched.

import { detectDrivingDynamics, type DrivingDynamicsSpan } from "../inferred-events.js";
import { findReadingNeighbors, type GpsRecord, isSpeedReading } from "../parser.js";
import { contentToWallUtc, type TripTimeline, wallToContentSec } from "../trips.js";

/** Longest tail, in footage seconds, that the last value is held across. A
 *  longer one is missing data and stays visible as a gap. */
const TIMELINE_END_HOLD_MAX_SEC = 1.5;

/** Absorbs rounding from projecting epoch timestamps onto the footage axis. */
const HOLD_EPSILON_SEC = 1e-6;

/** A held tail on the footage axis, from the last reading to the video end. */
export interface TimelineEndHold {
    /** Index of the held reading in the records. */
    index: number;
    startSec: number;
    endSec: number;
}

/** Whether a series ending at `lastSec` is held to `endSec`. */
export function canHoldToEnd(lastSec: number, endSec: number): boolean {
    const gapSec = endSec - lastSec;
    return gapSec > HOLD_EPSILON_SEC && gapSec <= TIMELINE_END_HOLD_MAX_SEC + HOLD_EPSILON_SEC;
}

/** The speed reading that still stands at the video end under the readout's
 *  lookup rule, or -1. A later row of its own source without speed ends it. */
function trailingSpeedIndex(records: readonly GpsRecord[], timeline: TripTimeline): number {
    const endUnix = contentToWallUtc(timeline, timeline.contentDurationSec);
    const readings = findReadingNeighbors(records, endUnix, isSpeedReading);
    if (readings?.kind !== "single") return -1;
    return records[readings.index]!.unixSeconds <= endUnix ? readings.index : -1;
}

/** The held speed tail of a trip, or null when the speed series reaches the
 *  video end, stops too early, or ends in a recorded loss of speed. */
export function speedEndHold(records: readonly GpsRecord[], timeline: TripTimeline): TimelineEndHold | null {
    const endSec = timeline.contentDurationSec;
    if (!(endSec > 0)) return null;
    const index = trailingSpeedIndex(records, timeline);
    if (index < 0) return null;
    const startSec = wallToContentSec(timeline, records[index]!.unixSeconds);
    return canHoldToEnd(startSec, endSec) ? { index, startSec, endSec } : null;
}

/** The held speed tail when `contentSec` lies inside it. Cheap elsewhere, so
 *  it can run on every timeupdate. */
export function speedEndHoldAt(
    records: readonly GpsRecord[],
    timeline: TripTimeline,
    contentSec: number,
): TimelineEndHold | null {
    if (!(timeline.contentDurationSec - contentSec <= TIMELINE_END_HOLD_MAX_SEC + HOLD_EPSILON_SEC)) return null;
    const hold = speedEndHold(records, timeline);
    return hold && contentSec > hold.startSec ? hold : null;
}

/** Appends a copy of the last value at `endSec` when the series stops shortly
 *  before it. A series that ends in a gap is left alone. */
export function holdLastPoint(points: Array<{ x: number; y: number }>, endSec: number): void {
    const last = points[points.length - 1];
    if (last && Number.isFinite(last.y) && canHoldToEnd(last.x, endSec)) points.push({ x: endSec, y: last.y });
}

export interface TimelineDynamics {
    spans: DrivingDynamicsSpan[];
    /** Footage second the last span's value is held to, or null. */
    holdEndSec: number | null;
}

/** Driving dynamics on the footage axis. The tail is measured from the last
 *  reading of the final movement, so the lanes end together with the speed
 *  curve even when that movement outlasts its final span. */
export function timelineDynamics(records: readonly GpsRecord[], timeline: TripTimeline): TimelineDynamics {
    let movementEnd = -1;
    const spans = detectDrivingDynamics(
        records,
        (unixSeconds) => wallToContentSec(timeline, unixSeconds),
        (index) => {
            movementEnd = index;
        },
    );
    const endSec = timeline.contentDurationSec;
    const last = spans[spans.length - 1];
    if (!last || movementEnd < 0 || last.endSec >= endSec - HOLD_EPSILON_SEC) return { spans, holdEndSec: null };
    const movementEndSec = wallToContentSec(timeline, records[movementEnd]!.unixSeconds);
    const reachesEnd = movementEndSec >= endSec - HOLD_EPSILON_SEC;
    const isHeld = reachesEnd || (canHoldToEnd(movementEndSec, endSec) && trailingSpeedIndex(records, timeline) >= 0);
    return { spans, holdEndSec: isHeld ? endSec : null };
}
