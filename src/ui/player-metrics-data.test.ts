import { beforeEach, describe, expect, it } from "vitest";

import { type GpsRecord, totalDistanceKm } from "../parser.js";
import { buildTripTimeline } from "../trips.js";
import { mapPositionAt } from "./map-position.js";
import { _resetForTests, resolvePlayerMetrics, resolveTripPlayerMetrics } from "./player-metrics-data.js";

function record(unixSeconds: number, overrides: Partial<GpsRecord> = {}): GpsRecord {
    return {
        unixSeconds,
        active: true,
        lat: 43,
        lon: 77 + (unixSeconds - 100) * 0.0001,
        speedMs: 10,
        bearingDeg: 90,
        accelXg: 0,
        accelYg: 0,
        accelZg: 0,
        mp4Filename: "sample.mp4",
        ...overrides,
    };
}

beforeEach(_resetForTests);

describe("resolvePlayerMetrics", () => {
    it.each([false, true])(
        "hides readouts through a zero-pair interval with active=%s and restores the recovered fix",
        (active) => {
            const records = [record(100), record(101, { active, lat: 0, lon: 0, accelYg: 0.8 }), record(102)];
            for (const target of [100, 100.2, 100.8, 101, 101.2, 101.8, 102]) {
                const metrics = resolvePlayerMetrics(records, target);
                expect(metrics.fix === "ok", `map/readout agreement at ${target}`).toBe(
                    mapPositionAt(records, target) !== null,
                );
            }
            expect(resolvePlayerMetrics(records, 100.2)).toMatchObject({ fix: "lost", distanceKm: null });
            expect(
                resolvePlayerMetrics(records, 101).record?.accelYg,
                "GPS loss preserves independent acceleration",
            ).toBe(0.8);
            expect(resolvePlayerMetrics(records, 102).record).toBe(records[2]);
        },
    );

    it("selects the valid concurrent channel for an exact timestamp", () => {
        const records = [record(99), record(100, { active: false, lat: 0, lon: 0 }), record(100), record(101)];
        const metrics = resolvePlayerMetrics(records, 100);
        expect(metrics.fix).toBe("ok");
        expect(metrics.record).toBe(records[2]);
        expect(metrics.distanceKm).toBeCloseTo(totalDistanceKm(records.slice(0, 3)), 9);
    });

    it("uses the nearest original sample for steady readouts between fixes", () => {
        const records = [record(100), record(102, { speedMs: 20 })];
        expect(resolvePlayerMetrics(records, 100.2).record).toBe(records[0]);
        expect(resolvePlayerMetrics(records, 101.8).record).toBe(records[1]);
    });

    it("reads the attached track's nearer point while camera rows without a fix sit between its points", () => {
        const trackPoint = (time: number) => record(time, { externalTrack: true, externalTrackKey: "route.gpx" });
        const records = [
            trackPoint(100),
            record(101, { lat: 0, lon: 0 }),
            record(102, { lat: 0, lon: 0 }),
            trackPoint(103),
        ];
        for (const target of [100.5, 101, 101.5, 102, 102.5]) {
            expect(resolvePlayerMetrics(records, target).fix, `readout at ${target}`).toBe("ok");
        }
        expect(resolvePlayerMetrics(records, 101.2).record).toBe(records[0]);
        const later = resolvePlayerMetrics(records, 102);
        expect(later.record).toBe(records[3]);
        expect(later.distanceKm).toBeCloseTo(totalDistanceKm(records), 9);
    });

    it("hides the readout with the map marker between attached points too far apart for the marker", () => {
        const trackPoint = (time: number) => record(time, { externalTrack: true, externalTrackKey: "route.gpx" });
        const cameraRows = Array.from({ length: 14 }, (_, offset) => record(101 + offset, { lat: 0, lon: 0 }));
        const records = [trackPoint(100), ...cameraRows, trackPoint(115)];
        for (const target of [100, 104, 105.5, 107.5, 111, 115]) {
            expect(resolvePlayerMetrics(records, target).fix === "ok", `map/readout agreement at ${target}`).toBe(
                mapPositionAt(records, target) !== null,
            );
        }
        expect(resolvePlayerMetrics(records, 104).fix, "near a point").toBe("ok");
        expect(resolvePlayerMetrics(records, 107.5)).toMatchObject({ fix: "lost", distanceKm: null });
    });

    it("matches the map's endpoint tolerance for a single fix", () => {
        const records = [record(100)];
        for (const target of [94, 95, 100, 105, 106]) {
            expect(resolvePlayerMetrics(records, target).fix === "ok").toBe(mapPositionAt(records, target) !== null);
        }
        expect(resolvePlayerMetrics(records, 106)).toEqual({ record: null, fix: "none", distanceKm: null });
    });

    it("rejects invalid coordinates and keeps recovered distances finite", () => {
        const records = [record(100), record(101, { lat: Number.NaN }), record(102, { lon: 181 }), record(103)];
        expect(resolvePlayerMetrics(records, 101).fix).toBe("lost");
        expect(resolvePlayerMetrics(records, 102).fix).toBe("lost");
        const recovered = resolvePlayerMetrics(records, 103);
        expect(recovered.fix).toBe("ok");
        expect(recovered.distanceKm).toBeCloseTo(totalDistanceKm([records[0]!, records[3]!]), 9);
    });

    it("recomputes distance when GPS calibration replaces a trip's records with a trimmed track", () => {
        const trip = { records: [record(100), record(101), record(102), record(103)] };
        const original = resolvePlayerMetrics(trip.records, 102).distanceKm;
        trip.records = trip.records.slice(2);
        expect(resolvePlayerMetrics(trip.records, 102).distanceKm, "trimmed route starts at zero").toBe(0);
        expect(resolvePlayerMetrics(trip.records, 103).distanceKm).toBeCloseTo(totalDistanceKm(trip.records), 9);
        expect(original).toBeGreaterThan(0);
    });

    it("has no fix for empty data or a non-finite playhead", () => {
        expect(resolvePlayerMetrics([], 100)).toEqual({ record: null, fix: "none", distanceKm: null });
        expect(resolvePlayerMetrics([record(100)], Number.NaN)).toEqual({
            record: null,
            fix: "none",
            distanceKm: null,
        });
    });
});

describe("resolveTripPlayerMetrics", () => {
    const timeline = (durationSec: number, wallDurationSec = durationSec) =>
        buildTripTimeline([{ startUtc: 100, durationSec, wallDurationSec, channels: {} }]);

    it("shows the held last reading up to the video end", () => {
        const records = [record(100), record(101, { speedMs: 12 })];
        const trip = { records, timeline: timeline(2) };
        expect(resolveTripPlayerMetrics(trip, 0.2).record).toBe(records[0]);
        expect(resolveTripPlayerMetrics(trip, 1.5).record).toBe(records[1]);
        expect(resolveTripPlayerMetrics(trip, 2)).toMatchObject({ record: records[1], fix: "ok" });
    });

    it("keeps the held reading on a time-lapse beyond the wall-clock tolerance", () => {
        const records = [record(100), record(190, { speedMs: 12 })];
        const trip = { records, timeline: timeline(10, 100) };
        expect(resolveTripPlayerMetrics(trip, 10)).toMatchObject({ record: records[1], fix: "ok" });
    });

    it("reads the same concurrent channel the curve ends on", () => {
        const records = [record(100), record(101, { speedMs: 12 }), record(101, { lon: 77.1, speedMs: 14 })];
        const metrics = resolveTripPlayerMetrics({ records, timeline: timeline(2) }, 1.8);
        expect(metrics.record?.speedMs).toBe(14);
    });

    it("keeps the usual lookup over a longer tail", () => {
        const records = [record(100), record(101)];
        const trip = { records, timeline: timeline(20) };
        for (const sec of [3, 19.5]) {
            expect(resolveTripPlayerMetrics(trip, sec)).toEqual(resolvePlayerMetrics(records, 100 + sec));
        }
    });
});
