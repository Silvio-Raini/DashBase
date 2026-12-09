import { describe, expect, it } from "vitest";
import type { GpsRecord } from "../parsers/types.js";
import { clipTripEvents, clipTripGpsPoints, recordsFromCloudPoints, trimRecordsToVideo } from "./cloud-gps-points.js";

function record(unixSeconds: number, lat: number, lon: number): GpsRecord {
    return {
        unixSeconds,
        active: true,
        lat,
        lon,
        bearingDeg: 0,
        speedMs: 0,
        accelXg: 0,
        accelYg: 0,
        accelZg: 0,
        mp4Filename: "clip.mp4",
    };
}

describe("clipTripGpsPoints", () => {
    it("keeps only fixes inside the export window and shifts time to the clip", () => {
        const trip = {
            startUtc: 1_000,
            durationSec: 60,
            records: [
                record(995, 52, 13),
                { ...record(1_002, 52.1, 13.1), accelYg: 0.8 },
                record(1_008, 52.2, 13.2),
                record(1_020, 52.3, 13.3),
                { ...record(1_005, 0, 0), active: true },
            ],
        };
        expect(clipTripGpsPoints(trip, 0, 10)).toEqual([
            { lat: 52.1, lon: 13.1, t: 2, speedMps: 0, bearingDeg: 0, accelXg: 0, accelYg: 0.8, accelZg: 0 },
            { lat: 52.2, lon: 13.2, t: 8, speedMps: 0, bearingDeg: 0, accelXg: 0, accelYg: 0, accelZg: 0 },
        ]);
    });

    it("falls back to the trip duration when endSec is null", () => {
        const trip = {
            startUtc: 1_000,
            durationSec: 5,
            records: [record(1_002, 52.1, 13.1), record(1_008, 52.2, 13.2)],
        };
        expect(clipTripGpsPoints(trip, 0, null)).toEqual([
            { lat: 52.1, lon: 13.1, t: 2, speedMps: 0, bearingDeg: 0, accelXg: 0, accelYg: 0, accelZg: 0 },
        ]);
    });

    it("leaves out speed the client only estimated", () => {
        const trip = {
            startUtc: 1_000,
            durationSec: 10,
            records: [{ ...record(1_002, 52.1, 13.1), speedMs: 9, speedSource: "estimated" as const }],
        };
        expect(clipTripGpsPoints(trip, 0, null)[0]).not.toHaveProperty("speedMps");
    });
});

describe("trimRecordsToVideo", () => {
    it("drops fixes beyond the video window", () => {
        const records = [record(1_000, 52, 13), record(1_005, 52.1, 13.1), record(1_020, 52.2, 13.2)];
        expect(trimRecordsToVideo(records, 1_000, 10).map((row) => row.unixSeconds)).toEqual([1_000, 1_005]);
    });
});

describe("recordsFromCloudPoints", () => {
    it("clips to the video duration and derives heading from motion", () => {
        const records = recordsFromCloudPoints(
            [
                { lat: 52, lon: 13, t: 0, accelYg: 0.9 },
                { lat: 52, lon: 13.001, t: 1 },
                { lat: 52, lon: 13.002, t: 2 },
                { lat: 52, lon: 13.01, t: 30 },
            ],
            {
                startUtc: 1_000,
                durationSec: 10,
                mp4Filename: "clip.mp4",
                videoKey: "key",
                assetId: "asset",
            },
        );
        expect(records.map((row) => row.unixSeconds)).toEqual([1_000, 1_001, 1_002]);
        // Eastward motion should face roughly 90°.
        expect(records[0]!.bearingDeg).toBeGreaterThan(80);
        expect(records[0]!.bearingDeg).toBeLessThan(100);
        expect(records[0]!.accelYg).toBe(0.9);
    });

    it("keeps camera-measured speed and bearing from the server", () => {
        const records = recordsFromCloudPoints(
            [
                { lat: 52, lon: 13, t: 0, speedMps: 12.5, bearingDeg: 180 },
                { lat: 52, lon: 13.001, t: 1, speedMps: 13, bearingDeg: 182 },
            ],
            { startUtc: 1_000, durationSec: 10, mp4Filename: "clip.mp4", videoKey: "key", assetId: "asset" },
        );
        expect(records.map((row) => row.speedMs)).toEqual([12.5, 13]);
        expect(records[0]!.speedSource).toBe("measured");
        expect(records[0]!.bearingDeg).toBe(180);
    });
});

describe("clipTripEvents", () => {
    it("keeps brake events inside the export window", () => {
        const trip = {
            startUtc: 1_000,
            durationSec: 60,
            events: [
                { kind: "brake" as const, unixSeconds: 1_002, relSec: 2, severity: 0.7, recordIndex: 0 },
                { kind: "brake" as const, unixSeconds: 1_020, relSec: 20, severity: 0.9, recordIndex: 1 },
            ],
        };
        expect(clipTripEvents(trip, 0, 10)).toEqual([{ offsetSec: 2, kind: "brake", severity: 0.7 }]);
    });
});
