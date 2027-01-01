import { describe, expect, it } from "vitest";
import { type MovingVehicle, type RoadSample, trackLanes } from "./lane-tracks.js";
import type { LaneLine } from "./lanes.js";

const HORIZON = 0.5;

function line(foot: number): LaneLine {
    const b = (foot - 0.5) / 0.5;
    return { a: foot - b, b, c: 0, top: 0.55, bottom: 0.96, confidence: 0.9, style: "dashed" };
}

function road(feet: number[], frames = 8): RoadSample[] {
    return Array.from({ length: frames }, (_, index) => ({
        index,
        scene: {
            lines: feet.map(line),
            horizon: HORIZON,
            isDrivable: () => true,
        },
    }));
}

const frontView = {
    front: 0.96,
    rear: 0.02,
    side: 0.02,
    crops: 2,
    each: [
        [0.96, 0.02, 0.02],
        [0.95, 0.03, 0.02],
    ],
};

const rearView = {
    front: 0.03,
    rear: 0.95,
    side: 0.02,
    crops: 2,
    each: [
        [0.03, 0.95, 0.02],
        [0.02, 0.96, 0.02],
    ],
};

function car(x: number, view: MovingVehicle["view"], frames = 4, grow = 0.012): MovingVehicle {
    return {
        view,
        samples: Array.from({ length: frames }, (_, index) => {
            const w = 0.08 + grow * index;
            return { index, x, bottom: 0.78, w, h: w * 0.8 };
        }),
    };
}

function directions(vehicles: MovingVehicle[], feet = [0.32, 0.68, 0.08], facing: "front" | "rear" = "front") {
    const tracked = trackLanes(road(feet), vehicles, () => true, {
        stepSec: 0.5,
        width: 1280,
        height: 720,
        facing,
    });
    return tracked.get(2)?.lanes.map((lane) => lane.direction) ?? [];
}

describe("opposite lanes", () => {
    it("colors the left neighbor after the front view repeats", () => {
        expect(directions([car(0.32, frontView)])).toContain("opposite");
    });

    it("leaves the line uncolored after a single sighting", () => {
        expect(directions([car(0.32, frontView, 1)])).not.toContain("opposite");
    });

    it("ignores a rear view on the left", () => {
        expect(directions([car(0.32, rearView)])).not.toContain("opposite");
    });

    it("ignores a front view on the right", () => {
        expect(directions([car(0.82, frontView)])).not.toContain("opposite");
    });

    it("colors the neighbor when no line lies beyond it", () => {
        expect(directions([car(0.32, frontView)], [0.32, 0.68, 0.08])).toContain("opposite");
    });

    it("does not recolor the neighbor for traffic beyond a median", () => {
        expect(directions([car(0.02, frontView)], [0.32, 0.68, 0.08])).not.toContain("opposite");
    });

    it("clears the color when a following vehicle uses the same lane", () => {
        const following: MovingVehicle = {
            samples: Array.from({ length: 8 }, (_, index) => ({
                index,
                x: 0.32,
                bottom: 0.8,
                w: 0.1,
                h: 0.08,
            })),
        };
        expect(directions([car(0.18, frontView), following])).not.toContain("opposite");
    });

    it("mirrors the side on a rear camera", () => {
        const leaving = car(0.66, rearView, 4, -0.008);
        expect(directions([leaving], [0.32, 0.68, 0.92], "rear")).toContain("opposite");
        expect(directions([car(0.32, rearView, 4, -0.008)], [0.32, 0.68, 0.08], "rear")).not.toContain("opposite");
    });

    it("counts a slow approach once the front is clear", () => {
        expect(directions([car(0.32, frontView, 4, 0.006)])).toContain("opposite");
    });
});
