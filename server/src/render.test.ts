import { describe, expect, it } from "vitest";
import { blurFilterGraph, readBlurBoxes, readRenderPayload } from "./render.js";

describe("readBlurBoxes", () => {
    it("clamps boxes to the frame and drops unusable ones", () => {
        const boxes = readBlurBoxes([
            { startSec: 1, endSec: 3, x: 0.9, y: -0.1, w: 0.3, h: 0.3, style: "pixelate" },
            { startSec: 2, endSec: 1, x: 0, y: 0, w: 0.5, h: 0.5 },
            { startSec: 0, endSec: 1, x: 0.2, y: 0.2, w: 0, h: 0.5 },
            { startSec: 0, endSec: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2, style: "unknown" },
        ]);
        expect(boxes).toHaveLength(2);
        expect(boxes[0]!.x).toBe(0.9);
        expect(boxes[0]!.w).toBeCloseTo(0.1);
        expect(boxes[0]!.y).toBe(0);
        expect(boxes[0]!.h).toBeCloseTo(0.2);
        expect(boxes[1]!.style).toBe("blur");
    });
});

describe("readRenderPayload", () => {
    it("needs a source and a forward range", () => {
        expect(readRenderPayload({ startSec: 0 })).toBeNull();
        expect(readRenderPayload({ sourceAssetId: "a", startSec: 5, endSec: 2 })).toBeNull();
        expect(readRenderPayload({ sourceAssetId: "a", startSec: 1, endSec: null })).toEqual({
            sourceAssetId: "a",
            startSec: 1,
            endSec: null,
            blur: [],
        });
    });
});

describe("blurFilterGraph", () => {
    it("shifts boxes to the clip and paints fills last", () => {
        const graph = blurFilterGraph(
            [
                { startSec: 12, endSec: 15, x: 0.1, y: 0.2, w: 0.3, h: 0.1, style: "fill" },
                { startSec: 11, endSec: 14, x: 0.5, y: 0.5, w: 0.2, h: 0.2, style: "blur" },
                { startSec: 0, endSec: 5, x: 0, y: 0, w: 0.1, h: 0.1, style: "blur" },
            ],
            10,
        );
        expect(graph).toBe(
            [
                "[0:v]split=2[base][s0]",
                "[s0]crop=w=iw*0.2:h=ih*0.2:x=iw*0.5:y=ih*0.5,boxblur=luma_radius=min(w\\,h)/5:luma_power=2:chroma_radius=min(cw\\,ch)/5:chroma_power=2[b0]",
                "[base][b0]overlay=x=main_w*0.5:y=main_h*0.5:enable=between(t\\,1\\,4)[v0]",
                "[v0]drawbox=x=iw*0.1:y=ih*0.2:w=iw*0.3:h=ih*0.1:color=black:t=fill:enable=between(t\\,2\\,5)[vout]",
            ].join(";"),
        );
    });

    it("returns null when every box ends before the cut", () => {
        expect(blurFilterGraph([{ startSec: 0, endSec: 2, x: 0, y: 0, w: 0.5, h: 0.5, style: "blur" }], 5)).toBeNull();
    });
});
