import { describe, expect, it } from "vitest";
import {
    type AnalysisContext,
    type AnalysisPaint,
    drawAnalysisFrame,
    OBJECT_TAGS,
    type ObjectTag,
    signText,
} from "./draw.js";
import { readVideoAnalysis } from "./read.js";
import {
    ANALYSIS_COLOR_KEYS,
    type AnalysisColors,
    CATEGORY_TOGGLES,
    defaultAnalysisSettings,
    MANEUVER_TOGGLES,
    readAnalysisSettings,
    visibleFrame,
} from "./settings.js";
import { createTimeline, frameAt } from "./timeline.js";
import { tracksOf } from "./tracks.js";
import { ANALYSIS_CATEGORIES, type AnalysisFrame, hasAnalysisContent, type VideoAnalysis } from "./types.js";

function frame(t: number, parts: Partial<AnalysisFrame> = {}): AnalysisFrame {
    return {
        t,
        pedestrians: [],
        cyclists: [],
        vehicles: [],
        trafficSigns: [],
        trafficLights: [],
        lanes: [],
        ...parts,
    };
}

function analysis(frames: AnalysisFrame[]): VideoAnalysis {
    return { videoId: "a", fps: 30, width: 1000, height: 500, frames };
}

const car = (x: number, id = "v1") => ({ id, type: "car" as const, box: [x, 100, 50, 40] as const, confidence: 0.8 });
const object = (id: string) => ({ id, box: [10, 10, 20, 20] as const, confidence: 0.9 });

const FULL = frame(1, {
    pedestrians: [object("p1")],
    cyclists: [object("c1")],
    vehicles: [car(100), { ...car(300, "v2"), type: "tractor" }],
    trafficSigns: [{ ...object("s1"), label: "speed_50" }],
    trafficLights: [{ ...object("t1"), state: "green" }],
    lanes: [
        {
            id: "l1",
            direction: "same",
            style: "dashed",
            points: [
                [100, 500],
                [400, 250],
            ],
        },
    ],
});

describe("analysis timeline", () => {
    const timeline = createTimeline(
        analysis([
            frame(0, { vehicles: [car(100), car(500, "gone")] }),
            frame(0.5, { vehicles: [car(200), car(700, "new")] }),
            frame(1, { vehicles: [car(300)] }),
            frame(10, { vehicles: [car(300)] }),
        ]),
    );

    it("moves an object between two samples by its id", () => {
        const at = frameAt(timeline, 0.25)!;
        expect(at.vehicles[0]!.box[0]).toBeCloseTo(150);
        expect(at.vehicles[0]!.id).toBe("v1");
        expect(frameAt(timeline, 0.5)!.vehicles[0]!.box[0]).toBe(200);
    });

    it("takes unmatched objects from the nearer sample", () => {
        expect(frameAt(timeline, 0.1)!.vehicles.map((v) => v.id)).toEqual(["v1", "gone"]);
        expect(frameAt(timeline, 0.4)!.vehicles.map((v) => v.id)).toEqual(["v1", "new"]);
    });

    it("shows nothing in long gaps and after the end", () => {
        expect(frameAt(timeline, 1.2)).not.toBeNull();
        expect(frameAt(timeline, 5)).toBeNull();
        expect(frameAt(timeline, 11)).toBeNull();
        expect(frameAt(createTimeline(analysis([])), 0)).toBeNull();
    });

    it("keeps style and id of lanes and other markings while moving them", () => {
        const lane = FULL.lanes[0]!;
        const moved = { ...lane, points: lane.points.map(([x, y]) => [x + 20, y] as const) };
        const marking = { id: "m1", kind: "stop_line", points: lane.points, attributes: { status: "clear" } };
        const lines = createTimeline(
            analysis([
                frame(0, { lanes: [lane], roadMarkings: [marking] }),
                frame(1, { lanes: [moved], roadMarkings: [{ ...marking, points: moved.points }] }),
            ]),
        );
        const at = frameAt(lines, 0.5)!;
        expect(at.lanes[0]).toMatchObject({ id: "l1", style: "dashed", direction: "same" });
        expect(at.lanes[0]!.points[0]![0]).toBeCloseTo(110);
        expect(at.roadMarkings![0]).toMatchObject({ id: "m1", kind: "stop_line", attributes: { status: "clear" } });
        expect(at.roadMarkings![0]!.points[0]![0]).toBeCloseTo(110);
    });

    it("collects the samples of each track", () => {
        const tracks = tracksOf(analysis([...timeline.frames]), (f) => f.vehicles);
        expect(tracks.get("v1")!.map((sample) => sample.t)).toEqual([0, 0.5, 1, 10]);
        expect(tracks.get("new")).toHaveLength(1);
    });
});

describe("analysis settings", () => {
    it("shows every category by default and hides exactly the one switched off", () => {
        expect(visibleFrame(FULL, defaultAnalysisSettings())).toEqual(FULL);
        for (const category of ANALYSIS_CATEGORIES) {
            const shown = visibleFrame(FULL, { ...defaultAnalysisSettings(), [CATEGORY_TOGGLES[category]]: false });
            expect(shown, category).toEqual({ ...FULL, [category]: [] });
        }
    });

    it("filters vehicle types", () => {
        const settings = defaultAnalysisSettings();
        settings.vehicleTypes.car = false;
        expect(visibleFrame(FULL, settings).vehicles.map((v) => v.type)).toEqual(["tractor"]);
    });

    it("switches the drivable area apart from lanes and maneuver hints", () => {
        const drivableArea = [
            [0, 500],
            [500, 250],
            [1000, 500],
        ] as const;
        const solidLines = [{ id: "sl1", points: FULL.lanes[0]!.points, status: "warning" as const }];
        const scene = { ...FULL, drivableArea, solidLines };
        const settings = defaultAnalysisSettings();
        expect(settings.showDrivableArea).toBe(true);
        expect(visibleFrame(scene, settings)).toEqual(scene);
        expect(visibleFrame(scene, { ...settings, showDrivableArea: false })).toEqual({ ...FULL, solidLines });
        expect(visibleFrame(scene, { ...settings, showLanes: false })).toEqual({ ...scene, lanes: [] });
        for (const toggle of Object.values(MANEUVER_TOGGLES)) {
            expect(visibleFrame(scene, { ...settings, [toggle]: false }).drivableArea, toggle).toEqual(drivableArea);
        }
        expect(readAnalysisSettings({ showLanes: false }).showDrivableArea, "saved before the toggle").toBe(true);
        expect(readAnalysisSettings({ showDrivableArea: false }).showDrivableArea).toBe(false);
        expect(readAnalysisSettings({ showDrivableArea: "no" }).showDrivableArea).toBe(true);
    });

    it("shows plates by default, also in settings saved before their toggle", () => {
        expect(defaultAnalysisSettings().showPlates).toBe(true);
        const earlier = readAnalysisSettings({ showLanes: false, showDistance: false });
        expect(earlier.showPlates, "saved before the toggle").toBe(true);
        expect(earlier.showDistance, "earlier choices stay").toBe(false);
        expect(readAnalysisSettings({ showPlates: false }).showPlates).toBe(false);
        expect(readAnalysisSettings({ showPlates: "no" }).showPlates).toBe(true);
    });

    it("restores saved settings and ignores malformed ones", () => {
        const read = readAnalysisSettings({
            showLanes: false,
            showDistance: false,
            showVehicles: "no",
            vehicleTypes: { van: false },
            colors: { pedestrians: "#ABCDEF", cyclists: "red", unknown: "#000000" },
        });
        expect(read.showLanes).toBe(false);
        expect(read.showDistance).toBe(false);
        expect(read.showVehicles).toBe(true);
        expect(read.vehicleTypes.van).toBe(false);
        expect(read.colors).toEqual({ pedestrians: "#abcdef" });
        expect(readAnalysisSettings(null)).toEqual(defaultAnalysisSettings());
        expect(readAnalysisSettings({ showStopLines: false }).showStopLines).toBe(false);
        expect(readAnalysisSettings({ showYieldLines: false, showConstructionLines: false })).toMatchObject({
            showYieldLines: false,
            showConstructionLines: false,
            showStopLines: true,
        });
    });

    it("draws no marking of a kind whose toggle is off", () => {
        const stop = {
            id: "st1",
            points: [
                [10, 40],
                [80, 40],
            ] as const,
            status: "clear" as const,
            confidence: 0.8,
        };
        const scene = frame(1, {
            stopLines: [stop],
            yieldLines: [{ id: "yl1", type: "dashed", points: stop.points, status: "clear", confidence: 0.7 }],
            lanes: FULL.lanes,
        });
        const settings = defaultAnalysisSettings();
        expect(visibleFrame(scene, { ...settings, showStopLines: false }).stopLines).toBeUndefined();
        expect(visibleFrame(scene, { ...settings, showStopLines: false }).yieldLines).toHaveLength(1);
        expect(visibleFrame(scene, { ...settings, showYieldLines: false }).yieldLines).toBeUndefined();
        expect(visibleFrame(scene, { ...settings, showStopLines: false }).lanes).toEqual(FULL.lanes);
    });
});

describe("reading an analysis", () => {
    it("keeps a complete analysis unchanged", () => {
        const marking = {
            id: "m1",
            kind: "yield_line",
            shape: "polygon" as const,
            confidence: 0.7,
            points: [
                [0, 0],
                [10, 0],
                [5, 5],
            ] as const,
            attributes: { type: "shark_teeth" },
        };
        const source = analysis([{ ...FULL, drivableArea: marking.points, roadMarkings: [marking] }]);
        expect(readVideoAnalysis(JSON.parse(JSON.stringify(source)))).toEqual(source);
    });

    it("keeps stop, yield and construction lines and drops broken ones", () => {
        const stop = {
            id: "st1",
            points: [
                [10, 40],
                [80, 40],
            ],
            status: "crossed",
            confidence: 0.8,
        };
        const read = readVideoAnalysis({
            width: 100,
            height: 50,
            frames: [
                {
                    t: 1,
                    stopLines: [stop, { id: "bad", points: [[1, 1]] }],
                    yieldLines: [{ id: "yl1", points: stop.points, confidence: 0.7 }],
                    constructionLines: [
                        { id: "cl1", points: stop.points, confidence: 0.6, hasConflictWithLegacyMarking: true },
                    ],
                },
            ],
        })!;
        expect(read.frames[0]!.stopLines).toEqual([stop]);
        expect(read.frames[0]!.yieldLines).toEqual([
            { id: "yl1", points: stop.points, confidence: 0.7, type: "dashed", status: "clear" },
        ]);
        expect(read.frames[0]!.constructionLines?.[0]).toMatchObject({ id: "cl1", hasConflictWithLegacyMarking: true });
        expect(hasAnalysisContent(read)).toBe(true);
    });

    it("drops malformed entries and rejects other responses", () => {
        expect(readVideoAnalysis({})).toBeNull();
        const read = readVideoAnalysis({
            width: 100,
            height: 50,
            frames: [
                {
                    t: 1,
                    vehicles: [
                        { ...car(1), type: "tram" },
                        { id: "x", box: [1, 2] },
                    ],
                    lanes: [{ id: "l" }],
                },
                { t: 0.5 },
            ],
        })!;
        expect(read.frames).toEqual([frame(1, { vehicles: [{ ...car(1), type: "other" }] })]);
        expect(hasAnalysisContent(read)).toBe(true);
        expect(hasAnalysisContent(analysis([frame(0)]))).toBe(false);
    });
});

describe("drawing an analysis", () => {
    const colors = Object.fromEntries(
        ANALYSIS_COLOR_KEYS.map((key, i) => [key, `#1000${(i + 16).toString(16)}`]),
    ) as AnalysisColors;
    const paint: AnalysisPaint = {
        settings: defaultAnalysisSettings(),
        colors,
        halo: "#00000080",
        labelBackground: "#000000b0",
        labelText: "#ffffff",
        lightColors: { red: "#ff0000", yellow: "#ffff00", green: "#00ff00" },
        signLabels: { stop: "Stop" },
        speedLabel: "Limit {speed}",
        fontFamily: "sans-serif",
    };

    /** Records the colors painted, in order, and the extent of every path. */
    function recorder() {
        const painted: string[] = [];
        const paths: number[][] = [];
        const texts: string[] = [];
        let outlines = 0;
        let extent: number[] = [];
        const mark = (x: number, y: number) => {
            extent = extent.length
                ? [Math.min(extent[0]!, x), Math.min(extent[1]!, y), Math.max(extent[2]!, x), Math.max(extent[3]!, y)]
                : [x, y, x, y];
        };
        const record = (style: string) => {
            const color = style.slice(0, 7);
            if (color.startsWith("#10") && painted.at(-1) !== color) painted.push(color);
            if (color === "#00ff00") painted.push(color);
            paths.push(extent);
        };
        const ctx = {
            strokeStyle: "",
            fillStyle: "",
            save() {},
            restore() {},
            beginPath: () => {
                extent = [];
            },
            moveTo: (x: number, y: number) => {
                outlines += 1;
                mark(x, y);
            },
            lineTo: mark,
            arcTo: mark,
            rect: (x: number, y: number, w: number, h: number) => {
                mark(x, y);
                mark(x + w, y + h);
            },
            closePath() {},
            arc: (x: number, y: number) => mark(x, y),
            setLineDash() {},
            createLinearGradient: () => {
                let first = "";
                return {
                    addColorStop: (_: number, color: string) => {
                        first ||= color;
                    },
                    toString: () => first,
                };
            },
            fill: () => record(String(ctx.fillStyle)),
            stroke: () => record(String(ctx.strokeStyle)),
            fillText: (text: string) => texts.push(text),
            measureText: () => ({ width: 30 }),
        };
        return {
            ctx: ctx as unknown as AnalysisContext,
            painted,
            paths,
            texts,
            outlines: () => outlines,
        };
    }

    const place = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
    const scale = { line: 2, font: 12 };

    it("paints each category in its color, nearer road users last", () => {
        const r = recorder();
        expect(drawAnalysisFrame(r.ctx, FULL, place, paint, scale)).toBe(7);
        expect(r.painted).toEqual([
            colors["lane-same"],
            colors.cyclists,
            colors.pedestrians,
            colors["vehicle-car"],
            colors["vehicle-tractor"],
            colors.trafficSigns,
            colors.trafficLights,
            "#00ff00",
            "#00ff00",
        ]);
        expect(r.texts).toEqual(["Limit 50"]);
    });

    it("paints nothing when every category is off", () => {
        const settings = defaultAnalysisSettings();
        for (const toggle of Object.values(CATEGORY_TOGGLES)) settings[toggle] = false;
        const r = recorder();
        expect(drawAnalysisFrame(r.ctx, FULL, place, { ...paint, settings }, scale)).toBe(0);
        expect(r.paths).toEqual([]);
    });

    it("follows a scaled and mirrored placement", () => {
        const r = recorder();
        drawAnalysisFrame(
            r.ctx,
            frame(0, { vehicles: [car(100)] }),
            { x: 500, y: 10, scaleX: -0.5, scaleY: 0.5 },
            paint,
            scale,
        );
        expect(r.paths.at(-1)).toEqual([425, 60, 450, 80]);
    });

    it("breaks dashed lanes into dashes and tints the lane between two lines", () => {
        const lane = FULL.lanes[0]!;
        const solid = { ...lane, style: "solid" as const };
        const dashed = recorder();
        drawAnalysisFrame(dashed.ctx, frame(0, { lanes: [lane] }), place, paint, scale);
        const plain = recorder();
        drawAnalysisFrame(plain.ctx, frame(0, { lanes: [solid] }), place, paint, scale);
        expect(dashed.outlines()).toBeGreaterThan(plain.outlines());

        const right = {
            ...solid,
            id: "l2",
            points: [
                [900, 500],
                [600, 250],
            ] as const,
        };
        const both = recorder();
        expect(drawAnalysisFrame(both.ctx, frame(0, { lanes: [solid, right] }), place, paint, scale)).toBe(2);
        expect(both.paths).toHaveLength(plain.paths.length * 2 + 1);
        expect(both.paths[0]).toEqual([100, 250, 900, 500]);
    });

    it("tags the largest road users and fills the drivable area", () => {
        const objectTags = Object.fromEntries(OBJECT_TAGS.map((tag) => [tag, tag])) as Record<ObjectTag, string>;
        const drivableArea = [
            [0, 500],
            [500, 250],
            [1000, 500],
        ] as const;
        const scene = frame(0, { vehicles: [car(100), { ...car(600, "v2"), box: [600, 100, 10, 10] }], drivableArea });
        const tagged = { ...paint, objectTags, percentLabel: "{percent} %" };
        const r = recorder();
        expect(drawAnalysisFrame(r.ctx, scene, { ...place, width: 1000, height: 500 }, tagged, scale)).toBe(3);
        expect(r.texts).toEqual(["car 80 %"]);
        expect(r.painted[0]).toBe(colors["lane-same"]);
        expect(hasAnalysisContent(analysis([frame(0, { drivableArea })]))).toBe(true);
    });

    it("leaves out only the drivable area when it is switched off", () => {
        const left = FULL.lanes[0]!;
        const right = {
            ...left,
            id: "l2",
            points: [
                [900, 500],
                [600, 250],
            ] as const,
        };
        const lanes = [left, right];
        const drivableArea = [
            [0, 500],
            [500, 200],
            [1000, 500],
        ] as const;
        const scene = frame(0, { lanes, drivableArea });
        const draw = (shown: AnalysisFrame, change = {}) => {
            const r = recorder();
            const count = drawAnalysisFrame(
                r.ctx,
                shown,
                place,
                { ...paint, settings: { ...paint.settings, ...change } },
                scale,
            );
            return { count, paths: r.paths };
        };
        const onlyLanes = draw(frame(0, { lanes }));
        expect(onlyLanes.paths[0], "fill of the own lane").toEqual([100, 250, 900, 500]);
        expect(draw(scene, { showDrivableArea: true }).count).toBe(3);
        expect(draw(scene, { showDrivableArea: false })).toEqual(onlyLanes);
        expect(draw(scene, { showLanes: false })).toEqual({
            count: 1,
            paths: [
                [0, 200, 1000, 500],
                [0, 200, 1000, 500],
            ],
        });
        expect(draw(frame(0, { drivableArea }), { showDrivableArea: false })).toEqual({ count: 0, paths: [] });
    });

    it("fills an opposite lane in the oncoming color and leaves the own lane green", () => {
        const line = (id: string, direction: "same" | "opposite", points: readonly (readonly [number, number])[]) => ({
            id,
            direction,
            style: "solid" as const,
            points,
        });
        const ownLeft = line("l1", "same", [
            [300, 500],
            [450, 250],
        ]);
        const ownRight = line("l2", "same", [
            [800, 500],
            [550, 250],
        ]);
        const opposite = line("l0", "opposite", [
            [80, 500],
            [350, 250],
        ]);
        const neighbor = line("l3", "same", [
            [80, 500],
            [350, 250],
        ]);
        const drivableArea = [
            [0, 500],
            [500, 200],
            [1000, 500],
        ] as const;
        const draw = (lanes: (typeof ownLeft)[], change = {}) => {
            const r = recorder();
            const count = drawAnalysisFrame(
                r.ctx,
                frame(0, { lanes, drivableArea }),
                place,
                { ...paint, settings: { ...paint.settings, ...change } },
                scale,
            );
            return { count, painted: r.painted, paths: r.paths };
        };

        const filled = draw([opposite, ownLeft, ownRight]);
        expect(filled.painted[0], "the road stays green first").toBe(colors["lane-same"]);
        expect(filled.painted, "the opposite lane uses the oncoming color").toContain(colors["lane-opposite"]);
        expect(filled.paths[2], "fill of the opposite lane").toEqual([80, 250, 450, 500]);
        expect(filled.paths[3], "fill of the own lane").toEqual([300, 250, 800, 500]);

        const sameNeighbor = draw([neighbor, ownLeft, ownRight]);
        expect(sameNeighbor.painted).not.toContain(colors["lane-opposite"]);
        expect(sameNeighbor.paths[2], "own lane stays the only extra fill").toEqual([300, 250, 800, 500]);

        const withoutArea = draw([opposite, ownLeft, ownRight], { showDrivableArea: false });
        expect(withoutArea.painted[0]).toBe(colors["lane-opposite"]);
        expect(withoutArea.paths[0], "opposite fill stays with the lanes").toEqual([80, 250, 450, 500]);

        const withoutLanes = draw([opposite, ownLeft, ownRight], { showLanes: false });
        expect(withoutLanes.painted).not.toContain(colors["lane-opposite"]);
        expect(withoutLanes.paths).toEqual([
            [0, 200, 1000, 500],
            [0, 200, 1000, 500],
        ]);
    });

    it("names known and unknown signs", () => {
        expect(signText("stop", paint)).toBe("Stop");
        expect(signText("deer_crossing", paint)).toBe("deer crossing");
    });
});
