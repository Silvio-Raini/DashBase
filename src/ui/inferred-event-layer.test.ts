import { describe, expect, it } from "vitest";

import type { InferredSegment } from "../inferred-events.js";
import { inferredSegmentAtLane, inferredSegmentsAtRelSec } from "./inferred-event-layer.js";

const early: InferredSegment = { kind: "brake", startRelSec: 2, endRelSec: 4, intensity: 0.5 };
const last: InferredSegment = { kind: "accel", startRelSec: 6, endRelSec: 9, intensity: 0.5 };
const hold = { index: 9, startSec: 9, endSec: 10 };

describe("inferred segments in a held tail", () => {
    it("keeps the segment active at the last reading through the tail", () => {
        const trip = { inferredSegments: [early, last] };
        expect(inferredSegmentsAtRelSec(trip, 9.5)).toEqual([]);
        expect(inferredSegmentsAtRelSec(trip, 9.5, hold)).toEqual([last]);
        expect(inferredSegmentsAtRelSec(trip, 10, hold)).toEqual([last]);
        expect(inferredSegmentsAtRelSec(trip, 5, hold)).toEqual([]);
        expect(last.endRelSec).toBe(9);
    });

    it("snaps a click in the held tail to that segment", () => {
        const geometry = { left: 0, right: 1000, top: 0, bottom: 100, xForSec: (sec: number) => sec * 100 };
        expect(inferredSegmentAtLane([early, last], geometry, 960, 110)).toBeNull();
        expect(inferredSegmentAtLane([early, last], geometry, 960, 110, hold)).toBe(last);
    });
});
