import { describe, expect, it } from "vitest";
import { tileBoxFromFrame } from "./plate-hit.js";
import { contentsOf, describeFrame, framePlacement } from "./video-analysis-view.js";

describe("video analysis view", () => {
    const geometry = { tileW: 800, tileH: 600, videoW: 1280, videoH: 720, frameW: 1920, frameH: 1080 };

    it("places the frame like the plate outlines, also zoomed and mirrored", () => {
        for (const extra of [
            {},
            { flipHorizontal: true },
            { flipVertical: true, zoomScale: 2, zoomOffsetX: -100, zoomOffsetY: -50 },
        ]) {
            const g = { ...geometry, ...extra };
            const place = framePlacement(g)!;
            const box = tileBoxFromFrame(g, { x: 200, y: 100, w: 400, h: 200 })!;
            const xs = [200, 600].map((x) => place.x + x * place.scaleX);
            const ys = [100, 300].map((y) => place.y + y * place.scaleY);
            expect(Math.min(...xs)).toBeCloseTo(box.x);
            expect(Math.max(...xs)).toBeCloseTo(box.x + box.w);
            expect(Math.min(...ys)).toBeCloseTo(box.y);
            expect(Math.max(...ys)).toBeCloseTo(box.y + box.h);
        }
        expect(framePlacement({ ...geometry, videoW: 0 })).toBeNull();
    });

    it("lists what an analysis contains", () => {
        const frame = {
            t: 0,
            pedestrians: [],
            cyclists: [],
            vehicles: [{ id: "v1", type: "van" as const, box: [0, 0, 1, 1] as const, confidence: 1 }],
            trafficSigns: [],
            trafficLights: [],
            lanes: [],
        };
        const contents = contentsOf([{ videoId: "a", fps: 30, width: 10, height: 10, frames: [frame] }]);
        expect([...contents.categories]).toEqual(["vehicles"]);
        expect([...contents.vehicleTypes]).toEqual(["van"]);
        expect(contents.hasDrivableArea).toBeFalsy();
        expect(describeFrame(frame)).toBe("vehicles:1");
    });

    it("lists the drivable area apart from the lanes", () => {
        const frame = {
            t: 0,
            pedestrians: [],
            cyclists: [],
            vehicles: [],
            trafficSigns: [],
            trafficLights: [],
            lanes: [],
            drivableArea: [
                [0, 10],
                [5, 5],
                [10, 10],
            ] as const,
        };
        const contents = contentsOf([{ videoId: "a", fps: 30, width: 10, height: 10, frames: [frame] }]);
        expect(contents.hasDrivableArea).toBe(true);
        expect([...contents.categories]).toEqual([]);
        expect(describeFrame(frame)).toBe("drivableArea:1");
    });
});
