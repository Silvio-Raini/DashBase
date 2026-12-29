import { describe, expect, it } from "vitest";
import {
    clampFileTimeSec,
    displayTimeSec,
    fileTimeSec,
    playbackCut,
    playbackDurationSec,
} from "./public-cut-window.js";

const CUT = { startSec: 1, endSec: 2 };

describe("playbackCut", () => {
    it("returns the saved range when it is shorter than the file", () => {
        expect(playbackCut(3, 1, 2)).toEqual(CUT);
    });

    it("treats a missing or file-length range as no cut", () => {
        expect(playbackCut(3, 0, 3)).toBeNull();
        expect(playbackCut(3, null, null)).toBeNull();
        expect(playbackCut(3, 1, null)).toBeNull();
    });
});

describe("playbackDurationSec", () => {
    it("shows the cut length", () => {
        expect(playbackDurationSec(3, CUT)).toBe(1);
    });

    it("keeps the file length when no cut is stored", () => {
        expect(playbackDurationSec(3, null)).toBe(3);
    });
});

describe("displayTimeSec", () => {
    it("starts the cut clock at the cut start", () => {
        expect(displayTimeSec(1, CUT)).toBe(0);
        expect(displayTimeSec(1.4, CUT)).toBeCloseTo(0.4);
        expect(displayTimeSec(2, CUT)).toBe(1);
    });

    it("clamps times outside the cut onto the cut clock", () => {
        expect(displayTimeSec(0, CUT)).toBe(0);
        expect(displayTimeSec(2.8, CUT)).toBe(1);
    });
});

describe("fileTimeSec", () => {
    it("maps the scrubber onto the saved cut", () => {
        expect(fileTimeSec(0, CUT, 3)).toBe(1);
        expect(fileTimeSec(0.5, CUT, 3)).toBe(1.5);
        expect(fileTimeSec(1, CUT, 3)).toBe(2);
    });

    it("keeps uncut seeking inside the file", () => {
        expect(fileTimeSec(-1, null, 3)).toBe(0);
        expect(fileTimeSec(4, null, 3)).toBe(3);
    });
});

describe("clampFileTimeSec", () => {
    it("holds playback inside the saved cut", () => {
        expect(clampFileTimeSec(0, CUT, 3)).toBe(1);
        expect(clampFileTimeSec(1.5, CUT, 3)).toBe(1.5);
        expect(clampFileTimeSec(2.6, CUT, 3)).toBe(2);
    });
});
