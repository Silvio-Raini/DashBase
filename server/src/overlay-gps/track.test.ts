import { describe, expect, it } from "vitest";
import { type OverlayReading, trackFromReadings } from "./track.js";

function reading(t: number, patch: Partial<OverlayReading> = {}): OverlayReading {
    return { t, lat: 48.1 + t * 0.0001, lon: 11.5, shape: "a", stepDeg: 1e-4, speedMps: null, ...patch };
}

function times(count: number): number[] {
    return Array.from({ length: count }, (_, t) => t);
}

function drive(count: number, patch: (t: number) => Partial<OverlayReading> = () => ({})): OverlayReading[] {
    return times(count).map((t) => reading(t, patch(t)));
}

describe("trackFromReadings", () => {
    it("keeps a plausible route", () => {
        const track = trackFromReadings(drive(10), times(10));
        expect(track).toHaveLength(10);
        expect(track[3]).toEqual({ lat: reading(3).lat, lon: 11.5, t: 3 });
    });

    it("returns nothing for fewer than three readings", () => {
        expect(trackFromReadings([], times(10))).toEqual([]);
        expect(trackFromReadings(drive(2), times(2))).toEqual([]);
    });

    it("drops a misread position and leaves the gap open", () => {
        const far = trackFromReadings(
            drive(10, (t) => (t === 4 ? { lat: 58.1004 } : {})),
            times(10),
        );
        expect(far.map((point) => point.t)).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9]);
        const near = trackFromReadings(
            drive(10, (t) => (t === 4 ? { lon: 11.501 } : {})),
            times(10),
        );
        expect(near.map((point) => point.t)).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9]);
    });

    it("returns nothing when the readings disagree", () => {
        const scattered = drive(12, (t) => ({ lat: 40 + ((t * 7) % 12), lon: 10 + ((t * 5) % 12) }));
        expect(trackFromReadings(scattered, times(12))).toEqual([]);
    });

    it("returns nothing when most samples in between are unreadable", () => {
        expect(trackFromReadings([reading(0), reading(10), reading(20), reading(30)], times(31))).toEqual([]);
    });

    it("keeps a route that starts late in the recording", () => {
        const late = drive(20).slice(12);
        expect(trackFromReadings(late, times(20)).map((point) => point.t)[0]).toBe(12);
    });

    it("keeps the printed speed when it matches the distance", () => {
        const track = trackFromReadings(
            drive(30, () => ({ speedMps: 11.111 })),
            times(30),
        );
        expect(track.every((point) => point.speedMps === 11.11)).toBe(true);
    });

    it("drops the printed speed everywhere when it is partial or contradicts the route", () => {
        const partial = trackFromReadings(
            drive(30, (t) => ({ speedMps: t === 5 ? null : 11 })),
            times(30),
        );
        const wrong = trackFromReadings(
            drive(60, () => ({ speedMps: 60 })),
            times(60),
        );
        for (const track of [partial, wrong]) {
            expect(track.length).toBeGreaterThan(0);
            expect(track.some((point) => point.speedMps !== undefined)).toBe(false);
        }
    });

    it("follows an overlay that refreshes its position every five seconds", () => {
        // 0.003 degrees in five seconds is faster than allowed within one second.
        const held = (t: number) => ({ lat: 48 + Math.floor(t / 5) * 0.003 });
        expect(trackFromReadings(drive(30, held), times(30)).map((point) => point.t)).toEqual([
            0, 5, 10, 15, 20, 25, 26, 27, 28, 29,
        ]);
        const withSpeed = trackFromReadings(
            drive(30, (t) => ({ lat: 48 + Math.floor(t / 5) * 0.001, speedMps: 22 })),
            times(30),
        );
        expect(withSpeed).toHaveLength(30);
    });

    it("keeps every reading of a parked car", () => {
        expect(
            trackFromReadings(
                drive(10, () => ({ lat: 48.1 })),
                times(10),
            ),
        ).toHaveLength(10);
    });
});
