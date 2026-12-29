import { describe, expect, it } from "vitest";
import { pointsForVisibleCut, storedCut, visibleDurationSec } from "./visible-cut.js";

describe("storedCut", () => {
    it("returns the saved range when it is shorter than the file", () => {
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: 8 })).toEqual({ startSec: 2, endSec: 8 });
    });

    it("treats a range that covers the file as no cut", () => {
        expect(storedCut(12, { trimStartSec: 0, trimEndSec: 12 })).toBeNull();
        expect(storedCut(12, { trimStartSec: 0.02, trimEndSec: 11.97 })).toBeNull();
    });
});

describe("visibleDurationSec", () => {
    it("shows the cut length in the library", () => {
        expect(visibleDurationSec({ durationSec: 12, overlay: { trimStartSec: 2, trimEndSec: 8 } })).toBe(6);
    });

    it("keeps the original length when no cut is stored", () => {
        expect(visibleDurationSec({ durationSec: 12, overlay: {} })).toBe(12);
        expect(visibleDurationSec({ durationSec: null })).toBeNull();
    });
});

describe("pointsForVisibleCut", () => {
    it("keeps the stored range of an overview track", () => {
        const points = [
            { lat: 52, lon: 13, t: 0 },
            { lat: 52.1, lon: 13.1, t: 1 },
            { lat: 52.2, lon: 13.2, t: 2 },
            { lat: 52.3, lon: 13.3, t: 3 },
        ];
        expect(pointsForVisibleCut(points, { startSec: 1, endSec: 2 }).map((point) => point.t)).toEqual([1, 2]);
    });
});
