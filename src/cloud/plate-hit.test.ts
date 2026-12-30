import { describe, expect, it } from "vitest";
import {
    framePointFromContain,
    hasPlateLocation,
    hitPlateReading,
    plateIsUncertain,
    readingsAtTime,
    tapPadFramePx,
    tileBoxFromFrame,
    type ContainGeometry,
    type PlaybackPlateReading,
} from "./plate-hit.js";

const BERLIN: PlaybackPlateReading = {
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.91,
    startSec: 0.5,
    endSec: 1.5,
    box: { x: 40, y: 80, w: 80, h: 24 },
};

const MUNICH: PlaybackPlateReading = {
    number: "M XY 987",
    country: "DE",
    city: "München",
    confidence: 0.4,
    startSec: 0.5,
    endSec: 1.5,
    box: { x: 400, y: 80, w: 80, h: 24 },
};

describe("plate hover hits", () => {
    it("keeps two plates in the same frame as separate hits", () => {
        const live = readingsAtTime([BERLIN, MUNICH], 1);
        expect(hitPlateReading(live, { x: 70, y: 90 }, () => 0)?.number).toBe("B AB 1234");
        expect(hitPlateReading(live, { x: 430, y: 90 }, () => 0)?.number).toBe("M XY 987");
        expect(hitPlateReading(live, { x: 250, y: 90 }, () => 0)).toBeNull();
    });

    it("ignores a reading outside its time span", () => {
        expect(readingsAtTime([BERLIN], 0.1)).toEqual([]);
        expect(readingsAtTime([BERLIN], 1).map((reading) => reading.number)).toEqual(["B AB 1234"]);
    });

    it("marks a weak reading uncertain and a strong one sure", () => {
        expect(plateIsUncertain(MUNICH)).toBe(true);
        expect(plateIsUncertain(BERLIN)).toBe(false);
    });

    it("expands a small plate to a 44px tap target without stealing the other plate", () => {
        const pad = tapPadFramePx(1, BERLIN.box);
        expect(pad).toBeGreaterThan(0);
        const padFor = (reading: PlaybackPlateReading) => tapPadFramePx(1, reading.box);
        expect(pad).toBe(tapPadFramePx(1, BERLIN.box));
        expect(hitPlateReading([BERLIN, MUNICH], { x: 32, y: 90 }, padFor)?.number).toBe("B AB 1234");
        expect(hitPlateReading([BERLIN, MUNICH], { x: 70, y: 90 }, padFor)?.number).toBe("B AB 1234");
        expect(hitPlateReading([BERLIN, MUNICH], { x: 430, y: 90 }, padFor)?.number).toBe("M XY 987");
    });

    it("maps a contain-fit pointer onto original-frame pixels", () => {
        const point = framePointFromContain({
            localX: 160,
            localY: 90,
            tileW: 320,
            tileH: 180,
            videoW: 640,
            videoH: 360,
            frameW: 640,
            frameH: 360,
        });
        expect(point?.x).toBeCloseTo(320);
        expect(point?.y).toBeCloseTo(180);
    });

    it("undoes zoom and a horizontal flip before the hit test", () => {
        const point = framePointFromContain({
            localX: 100,
            localY: 50,
            tileW: 200,
            tileH: 100,
            videoW: 200,
            videoH: 100,
            frameW: 200,
            frameH: 100,
            zoomScale: 2,
            zoomOffsetX: -50,
            zoomOffsetY: 0,
            flipHorizontal: true,
        });
        expect(point?.x).toBeCloseTo(125);
        expect(point?.y).toBeCloseTo(25);
    });
});

describe("plate outlines", () => {
    const geometry: ContainGeometry = { tileW: 400, tileH: 400, videoW: 640, videoH: 320, frameW: 1280, frameH: 640 };

    it("places a box inside the letterboxed picture", () => {
        expect(tileBoxFromFrame(geometry, { x: 320, y: 160, w: 128, h: 64 })).toEqual({ x: 100, y: 150, w: 40, h: 20 });
    });

    it("follows zoom and flips", () => {
        const view = { ...geometry, zoomScale: 2, zoomOffsetX: -100, zoomOffsetY: -200, flipHorizontal: true };
        expect(tileBoxFromFrame(view, { x: 0, y: 0, w: 320, h: 160 })).toEqual({ x: 500, y: 0, w: 200, h: 100 });
    });

    it("round-trips through the hover mapping", () => {
        const view = {
            ...geometry,
            tileW: 900,
            tileH: 300,
            zoomScale: 1.5,
            zoomOffsetX: -120,
            zoomOffsetY: -40,
            flipHorizontal: true,
            flipVertical: true,
        };
        const box = tileBoxFromFrame(view, BERLIN.box)!;
        const point = framePointFromContain({ ...view, localX: box.x + box.w / 2, localY: box.y + box.h / 2 });
        expect(point?.x).toBeCloseTo(BERLIN.box.x + BERLIN.box.w / 2);
        expect(point?.y).toBeCloseTo(BERLIN.box.y + BERLIN.box.h / 2);
    });

    it("has no place before the video size is known", () => {
        expect(tileBoxFromFrame({ ...geometry, videoW: 0 }, BERLIN.box)).toBeNull();
    });

    it("accepts only readings with a real box", () => {
        expect(hasPlateLocation(BERLIN)).toBe(true);
        expect(hasPlateLocation({ ...BERLIN, box: { x: 10, y: 10, w: 0, h: 20 } })).toBe(false);
    });
});
