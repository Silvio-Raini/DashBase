import { describe, expect, it } from "vitest";
import { playbackDisplay, storedCut, visibleDurationSec } from "./visible-cut.js";

describe("storedCut", () => {
    it("returns the saved range when it is shorter than the file", () => {
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: 8 })).toEqual({ startSec: 2, endSec: 8 });
    });

    it("treats a range that covers the file as no cut", () => {
        expect(storedCut(12, { trimStartSec: 0, trimEndSec: 12 })).toBeNull();
        expect(storedCut(12, { trimStartSec: 0.02, trimEndSec: 11.97 })).toBeNull();
    });

    it("ignores a missing or too-short end", () => {
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: null })).toBeNull();
        expect(storedCut(12, { trimStartSec: 2, trimEndSec: 2.1 })).toBeNull();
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

describe("playbackDisplay", () => {
    it("maps original times onto the visible cut", () => {
        expect(playbackDisplay(2, 12, { startSec: 2, endSec: 8 }, false)).toEqual({ currentSec: 0, durationSec: 6 });
        expect(playbackDisplay(5, 12, { startSec: 2, endSec: 8 }, false)).toEqual({ currentSec: 3, durationSec: 6 });
        expect(playbackDisplay(8, 12, { startSec: 2, endSec: 8 }, false)).toEqual({ currentSec: 6, durationSec: 6 });
    });

    it("keeps the original timeline while the cut is being edited", () => {
        expect(playbackDisplay(5, 12, { startSec: 2, endSec: 8 }, true)).toEqual({ currentSec: 5, durationSec: 12 });
    });
});
