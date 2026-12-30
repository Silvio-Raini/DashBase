import { describe, expect, it } from "vitest";
import {
    framePointFromContain,
    hasPlateLocation,
    hitPlateOutline,
    hitPlateReading,
    plateIsUncertain,
    readingsAtTime,
    shownPlateTime,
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

    it("moves the box along the stored history", () => {
        const moving: PlaybackPlateReading = {
            ...BERLIN,
            startSec: 0,
            endSec: 3,
            boxHistory: [
                { t: 0.5, x: 40, y: 80, w: 80, h: 24 },
                { t: 1.5, x: 120, y: 100, w: 120, h: 36 },
                { t: 2.5, x: 220, y: 100, w: 120, h: 36 },
            ],
        };
        const at = (t: number) => readingsAtTime([moving], t)[0]!.box;
        expect(at(1)).toEqual({ x: 80, y: 90, w: 100, h: 30 });
        expect(at(1.5)).toEqual({ x: 120, y: 100, w: 120, h: 36 });
        expect(at(2).x).toBeCloseTo(170);
        expect(moving.box).toEqual(BERLIN.box);

        const live = readingsAtTime([moving], 2.5);
        expect(hitPlateReading(live, { x: 280, y: 110 }, () => 0)?.number).toBe("B AB 1234");
        expect(hitPlateReading(live, { x: 70, y: 90 }, () => 0)).toBeNull();
    });

    it("shows no box before the first or after the last sample", () => {
        const first = { x: 40, y: 80, w: 80, h: 24 };
        const last = { x: 80, y: 80, w: 80, h: 24 };
        const moving = {
            ...BERLIN,
            startSec: 0,
            endSec: 3,
            boxHistory: [
                { t: 1, ...first },
                { t: 2, ...last },
            ],
        };
        expect(readingsAtTime([moving], 0.5)).toEqual([]);
        expect(readingsAtTime([moving], 2.5)).toEqual([]);
        expect(readingsAtTime([moving], 0.98)[0]!.box, "seek slack before").toEqual(first);
        expect(readingsAtTime([moving], 2.02)[0]!.box, "seek slack after").toEqual(last);
        const single = { ...moving, boxHistory: [{ t: 1, ...first }] };
        expect(readingsAtTime([single], 1)[0]!.box).toEqual(first);
        expect(readingsAtTime([single], 1.2)).toEqual([]);
    });

    it("does not move the box across an implausible jump", () => {
        const from = { t: 10, x: 1000, y: 600, w: 100, h: 30 };
        const across = (to: typeof from, t: number) =>
            readingsAtTime([{ ...BERLIN, startSec: 10, endSec: 20, boxHistory: [from, to] }], t)[0]?.box ?? null;
        const far = { t: 10.5, x: 2200, y: 580, w: 180, h: 120 };
        expect(across(far, 10.3), "far jump").toBeNull();
        expect(across(far, 10.02), "just after the first sample").toEqual({ x: 1000, y: 600, w: 100, h: 30 });
        expect(across(far, 10.48), "just before the second sample").toEqual({ x: 2200, y: 580, w: 180, h: 120 });
        expect(across({ ...from, t: 10.5, w: 200 }, 10.25), "sudden growth").toBeNull();
        expect(across({ ...from, t: 14 }, 12), "long gap").toBeNull();
        expect(across({ ...from, t: 10.5, x: 1100 }, 10.25)?.x, "steady move").toBeCloseTo(1050);
    });

    it("takes the time of the frame on screen while it fits the clock", () => {
        expect(shownPlateTime(6.824, 6.8)).toBe(6.8);
        expect(shownPlateTime(6.824, null), "no frame known").toBe(6.824);
        expect(shownPlateTime(9, 6.8), "frame from before a seek").toBe(9);
        expect(shownPlateTime(6, 6.8), "seek backward").toBe(6);
    });

    it("keeps the fixed box without a usable history", () => {
        expect(readingsAtTime([{ ...BERLIN, boxHistory: [] }], 1)[0]!.box).toEqual(BERLIN.box);
        const broken = { ...BERLIN, boxHistory: [{ t: 1, x: 0, y: 0, w: 0, h: 0 }] };
        expect(readingsAtTime([broken], 1)[0]!.box).toEqual(BERLIN.box);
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

describe("plate outline hits", () => {
    const view: ContainGeometry = { tileW: 640, tileH: 360, videoW: 640, videoH: 360, frameW: 640, frameH: 360 };
    const both = [BERLIN, MUNICH];

    it("hits the outlined plate under the pointer", () => {
        expect(hitPlateOutline(both, 1, view, { x: 80, y: 92 }, false)?.number).toBe("B AB 1234");
        expect(hitPlateOutline(both, 1, view, { x: 440, y: 92 }, false)?.number).toBe("M XY 987");
        expect(hitPlateOutline(both, 3, view, { x: 80, y: 92 }, false), "after the sighting").toBeNull();
    });

    it("keeps a mouse to the box and its line and gives a finger more room", () => {
        expect(hitPlateOutline(both, 1, view, { x: 80, y: 78 }, false)).not.toBeNull();
        expect(hitPlateOutline(both, 1, view, { x: 80, y: 72 }, false)).toBeNull();
        expect(hitPlateOutline(both, 1, view, { x: 80, y: 72 }, true)).not.toBeNull();
    });

    it("follows zoom and ignores a box zoomed out of the tile", () => {
        const zoomed = { ...view, zoomScale: 2, zoomOffsetX: -100, zoomOffsetY: 0 };
        expect(hitPlateOutline(both, 1, zoomed, { x: 60, y: 184 }, false)?.number).toBe("B AB 1234");
        expect(hitPlateOutline(both, 1, zoomed, { x: 780, y: 184 }, false)).toBeNull();
    });
});
