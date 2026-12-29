import { describe, expect, it } from "vitest";
import {
    editorTimeFromRouteHit,
    libraryRouteOpenHash,
    parseLibraryRouteTime,
    routeTimeAlongSegment,
} from "./route-hit.js";

describe("routeTimeAlongSegment", () => {
    it("interpolates between two timed points", () => {
        expect(routeTimeAlongSegment({ lat: 52, lon: 13, t: 1 }, { lat: 52.1, lon: 13.1, t: 2 }, 0.5)).toBe(1.5);
    });

    it("uses the nearer end when only one point has a time", () => {
        expect(routeTimeAlongSegment({ lat: 52, lon: 13, t: 4 }, { lat: 52.1, lon: 13.1 }, 0.2)).toBe(4);
        expect(routeTimeAlongSegment({ lat: 52, lon: 13 }, { lat: 52.1, lon: 13.1, t: 8 }, 0.8)).toBe(8);
    });

    it("returns null when neither end has a usable time", () => {
        expect(routeTimeAlongSegment({ lat: 52, lon: 13 }, { lat: 52.1, lon: 13.1, t: Number.NaN }, 0.5)).toBeNull();
    });
});

describe("editorTimeFromRouteHit", () => {
    it("subtracts the stored cut start", () => {
        expect(editorTimeFromRouteHit(1.5, 1)).toBe(0.5);
    });

    it("keeps the file time when no cut is stored", () => {
        expect(editorTimeFromRouteHit(2, 0)).toBe(2);
    });

    it("returns null when the hit has no time", () => {
        expect(editorTimeFromRouteHit(null, 1)).toBeNull();
    });
});

describe("libraryRouteOpenHash", () => {
    it("adds the editor time when the hit has one", () => {
        expect(libraryRouteOpenHash("clip", 0.5)).toBe("/library?assets=clip&t=0.5");
    });

    it("opens at the start when the time is missing", () => {
        expect(libraryRouteOpenHash("clip", null)).toBe("/library?assets=clip");
    });
});

describe("parseLibraryRouteTime", () => {
    it("reads a finite second", () => {
        expect(parseLibraryRouteTime("1.25")).toBe(1.25);
    });

    it("rejects a missing or negative value", () => {
        expect(parseLibraryRouteTime(null)).toBeNull();
        expect(parseLibraryRouteTime("-1")).toBeNull();
        expect(parseLibraryRouteTime("soon")).toBeNull();
    });
});
