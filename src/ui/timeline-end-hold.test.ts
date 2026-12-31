import { describe, expect, it } from "vitest";

import { detectDrivingDynamics } from "../inferred-events.js";
import type { GpsRecord } from "../parsers/types.js";
import { buildTripTimeline, type TripTimeline } from "../trips.js";
import { canHoldToEnd, holdLastPoint, speedEndHold, speedEndHoldAt, timelineDynamics } from "./timeline-end-hold.js";

const START = 1_780_000_000.37;

function timeline(durationSec: number, wallDurationSec = durationSec): TripTimeline {
    return buildTripTimeline([{ startUtc: START, durationSec, wallDurationSec, channels: {} }]);
}

function record(offset: number, overrides: Partial<GpsRecord> = {}): GpsRecord {
    return {
        unixSeconds: START + offset,
        active: true,
        lat: 50 + offset * 0.0001,
        lon: 10,
        bearingDeg: 0,
        speedMs: 10 + offset,
        accelXg: 0.1,
        accelYg: 0,
        accelZg: 0,
        mp4Filename: "clip.mp4",
        ...overrides,
    };
}

function track(count: number, step = 1): GpsRecord[] {
    return Array.from({ length: count }, (_, i) => record(i * step));
}

describe("canHoldToEnd", () => {
    it("holds tails up to 1.5 s and leaves longer ones open", () => {
        expect(canHoldToEnd(9, 10), "1 s tail").toBe(true);
        expect(canHoldToEnd(8.5, 10), "1.5 s tail").toBe(true);
        expect(canHoldToEnd(8.49, 10), "just over 1.5 s").toBe(false);
        expect(canHoldToEnd(4, 10), "6 s tail").toBe(false);
    });

    it("has nothing to hold at or past the end", () => {
        expect(canHoldToEnd(10, 10)).toBe(false);
        expect(canHoldToEnd(11, 10)).toBe(false);
        expect(canHoldToEnd(Number.NaN, 10)).toBe(false);
    });
});

describe("holdLastPoint", () => {
    it("appends the last value at the end", () => {
        const points = [
            { x: 8, y: 3 },
            { x: 9, y: 5 },
        ];
        holdLastPoint(points, 10);
        expect(points).toEqual([
            { x: 8, y: 3 },
            { x: 9, y: 5 },
            { x: 10, y: 5 },
        ]);
    });

    it("leaves long tails, trailing gaps and empty series alone", () => {
        const long = [{ x: 5, y: 1 }];
        holdLastPoint(long, 10);
        expect(long).toHaveLength(1);
        const gapped = [
            { x: 9, y: 1 },
            { x: 9.5, y: Number.NaN },
        ];
        holdLastPoint(gapped, 10);
        expect(gapped).toHaveLength(2);
        const empty: Array<{ x: number; y: number }> = [];
        holdLastPoint(empty, 10);
        expect(empty).toEqual([]);
    });
});

describe("speedEndHold", () => {
    it("holds the last reading to the video end without touching the records", () => {
        const records = track(10);
        const before = structuredClone(records);
        const hold = speedEndHold(records, timeline(10.5));
        expect(hold).toMatchObject({ index: 9, endSec: 10.5 });
        expect(hold?.startSec).toBeCloseTo(9);
        expect(records).toEqual(before);
    });

    it("does not hold a longer tail, a series reaching the end, or no data", () => {
        expect(speedEndHold(track(10), timeline(11)), "2 s tail").toBeNull();
        expect(speedEndHold(track(11), timeline(10)), "reading at the end").toBeNull();
        expect(speedEndHold(track(13), timeline(10)), "readings past the end").toBeNull();
        expect(speedEndHold([], timeline(10)), "no records").toBeNull();
        expect(speedEndHold(track(2), timeline(0)), "no footage").toBeNull();
    });

    it("keeps a recorded loss of speed at the end", () => {
        expect(speedEndHold([...track(10), record(9.5, { active: false })], timeline(10))).toBeNull();
        expect(speedEndHold([...track(10), record(9.5, { speedSource: "unavailable" })], timeline(10))).toBeNull();
    });

    it("holds an attached track past the camera's later rows without a fix", () => {
        const records: GpsRecord[] = track(10).map((r) => ({
            ...r,
            externalTrack: true,
            externalTrackKey: "route.gpx",
        }));
        records.push(record(9.5, { active: false }));
        expect(speedEndHold(records, timeline(10))?.index).toBe(9);
    });

    it("measures the tail in footage seconds on a time-lapse", () => {
        const hold = speedEndHold(track(10, 10), timeline(10, 100));
        expect(hold?.startSec).toBeCloseTo(9);
    });

    it("applies only after the held reading", () => {
        const records = track(10);
        const axis = timeline(10);
        expect(speedEndHoldAt(records, axis, 3)).toBeNull();
        expect(speedEndHoldAt(records, axis, 8.8)).toBeNull();
        expect(speedEndHoldAt(records, axis, 9.5)?.index).toBe(9);
        expect(speedEndHoldAt(records, axis, 10)?.index).toBe(9);
    });
});

describe("timelineDynamics", () => {
    it("holds the lanes over a short tail and keeps the measured spans", () => {
        const records = track(10);
        const { spans, holdEndSec } = timelineDynamics(records, timeline(10));
        expect(holdEndSec).toBe(10);
        expect(spans).toEqual(detectDrivingDynamics(records, (unix) => unix - START));
        expect(spans.at(-1)?.endSec).toBeCloseTo(9);
    });

    it("leaves a longer tail open", () => {
        expect(timelineDynamics(track(10), timeline(12)).holdEndSec).toBeNull();
    });

    it("measures from the last reading when it is too close for a span of its own", () => {
        // Spans end at 9 s; the movement runs on to 9.8 s.
        const records = track(50, 0.2);
        const { spans, holdEndSec } = timelineDynamics(records, timeline(11));
        expect(spans.at(-1)!.endSec).toBeLessThan(9.5);
        expect(holdEndSec).toBe(11);
    });

    it("does not carry an earlier movement across a break", () => {
        const broken = [...track(10), record(9.2, { active: false }), record(9.4)];
        expect(timelineDynamics(broken, timeline(10)).holdEndSec, "lone reading after a break").toBeNull();
        const lost = [...track(10), record(9.5, { active: false })];
        expect(timelineDynamics(lost, timeline(10)).holdEndSec, "loss of fix").toBeNull();
    });

    it("has nothing to hold without spans or when the spans reach the end", () => {
        expect(timelineDynamics([], timeline(10))).toEqual({ spans: [], holdEndSec: null });
        expect(timelineDynamics(track(11), timeline(10)).holdEndSec).toBeNull();
    });
});
