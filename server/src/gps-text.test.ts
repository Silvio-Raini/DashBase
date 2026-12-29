import { describe, expect, it } from "vitest";
import { clipTrackFromParent, parseGpsText } from "./gps-text.js";

describe("parseGpsText", () => {
    it("reads GPX points and the time offset", () => {
        const xml = `<gpx><trkseg><trkpt lon="13.4" lat="52.5"><time>2020-01-01T00:00:00Z</time></trkpt><trkpt lat="52.6" lon="13.5"><time>2020-01-01T00:00:10Z</time></trkpt></trkseg></gpx>`;
        const points = parseGpsText(new TextEncoder().encode(xml));
        expect(points).toEqual([
            { lat: 52.5, lon: 13.4, t: 0 },
            { lat: 52.6, lon: 13.5, t: 10 },
        ]);
    });

    it("reads a valid NMEA fix", () => {
        const line = "$GPRMC,120000.00,A,5230.00,N,01324.00,E,0.0,0.0,010120,,,A";
        const points = parseGpsText(new TextEncoder().encode(line));
        expect(points).toHaveLength(1);
        expect(points[0]?.lat).toBeCloseTo(52.5, 5);
        expect(points[0]?.lon).toBeCloseTo(13.4, 5);
    });
});

describe("clipTrackFromParent", () => {
    // About 13 m per second eastwards; speed equals the original's second.
    type Point = { lat: number; lon: number; t: number; speedMps?: number };
    const parent: Point[] = Array.from({ length: 60 }, (_, t) => ({ lat: 52, lon: 9 + t * 0.0002, t, speedMps: t }));
    const positionsOnly = (shiftSec: number): Point[] =>
        Array.from({ length: 60 - shiftSec }, (_, t) => ({ lat: 52, lon: 9 + (t + shiftSec) * 0.0002, t }));

    it("replaces a stored track that follows the original with the cut", () => {
        const track = clipTrackFromParent(parent, 10, 15, positionsOnly(10));
        expect(track.map((point) => point.t)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(track[0]?.speedMps).toBe(10);
    });

    it("keeps the timing of a GPS-synced track and adds the original's speed", () => {
        const synced = positionsOnly(5);
        const track = clipTrackFromParent(parent, 0, null, synced);
        expect(track).toHaveLength(synced.length);
        expect(track[0]?.t).toBe(0);
        expect(track[0]?.speedMps).toBe(5);
    });
});
