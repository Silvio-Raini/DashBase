import { describe, expect, it } from "vitest";
import { type AnalysisContext, type AnalysisPaint, drawAnalysisFrame } from "./draw.js";
import { readVideoAnalysis } from "./read.js";
import {
    ANALYSIS_COLOR_KEYS,
    type AnalysisColors,
    type AnalysisSettings,
    defaultAnalysisSettings,
    readAnalysisSettings,
    shownManeuvers,
    visibleFrame,
} from "./settings.js";
import { createTimeline, frameAt } from "./timeline.js";
import { type AnalysisFrame, hasAnalysisContent, type SolidLine, type TurnSignal } from "./types.js";

function frame(t: number, parts: Partial<AnalysisFrame> = {}): AnalysisFrame {
    return { t, pedestrians: [], cyclists: [], vehicles: [], trafficSigns: [], trafficLights: [], lanes: [], ...parts };
}

const line = (dx = 0, status: SolidLine["status"] = "violation"): SolidLine => ({
    id: "l1",
    points: [
        [300 + dx, 500],
        [450 + dx, 300],
    ],
    status,
    ...(status === "violation" ? { crossingBox: [330 + dx, 400, 80, 40] as const } : {}),
});

const signal = (dx = 0, parts: Partial<TurnSignal> = {}): TurnSignal => ({
    id: "ts1",
    vehicleId: "v1",
    vehicleBox: [400 + dx, 300, 160, 120],
    blinkerBox: [405 + dx, 340, 24, 16],
    direction: "left",
    isActive: true,
    confidence: 0.9,
    durationSec: 4,
    laneChange: {
        targetLaneDirection: "left",
        pathPoints: [
            [480 + dx, 420],
            [400 + dx, 390],
            [320 + dx, 360],
        ],
        targetZone: [
            [260 + dx, 400],
            [300 + dx, 350],
            [360 + dx, 350],
            [360 + dx, 400],
        ],
    },
    ...parts,
});

const car = (dx = 0) => ({ id: "v1", type: "car" as const, box: [400 + dx, 300, 160, 120] as const, confidence: 0.9 });
const SCENE = frame(1, { solidLines: [line()], turnSignals: [signal()] });
const analysis = (frames: AnalysisFrame[]) => ({ videoId: "a", fps: 30, width: 1000, height: 500, frames });

describe("maneuver data", () => {
    it("survives reading unchanged and counts as content", () => {
        const source = analysis([SCENE]);
        expect(readVideoAnalysis(JSON.parse(JSON.stringify(source)))).toEqual(source);
        expect(hasAnalysisContent(analysis([frame(0, { solidLines: [line(0, "normal")] })]))).toBe(true);
        expect(hasAnalysisContent(analysis([frame(0, { turnSignals: [signal(0, { isActive: false })] })]))).toBe(false);
    });

    it("drops malformed entries and fills optional ones", () => {
        const { isActive: _, ...bare } = signal();
        const read = readVideoAnalysis({
            width: 1000,
            height: 500,
            frames: [
                {
                    t: 0,
                    solidLines: [{ ...line(), status: "odd" }],
                    turnSignals: [
                        { ...bare, laneChange: { ...bare.laneChange, targetZone: undefined } },
                        { ...bare, id: "ts2", direction: "up" },
                    ],
                },
            ],
        })!;
        expect(read.frames[0]!.solidLines).toBeUndefined();
        expect(read.frames[0]!.turnSignals).toHaveLength(1);
        expect(read.frames[0]!.turnSignals![0]).toMatchObject({ isActive: true, laneChange: { targetZone: [] } });
    });
});

describe("maneuver settings", () => {
    it("restores the three toggles", () => {
        const read = readAnalysisSettings({ showSolidLineAlerts: false, showTurnSignals: false });
        expect([read.showSolidLineAlerts, read.showTurnSignals, read.showLaneChangePaths]).toEqual([
            false,
            false,
            true,
        ]);
    });

    it("filters each kind on its own", () => {
        const off = (toggle: keyof AnalysisSettings) => ({ ...defaultAnalysisSettings(), [toggle]: false });
        expect(shownManeuvers(SCENE, defaultAnalysisSettings())).toEqual({
            solidLines: 1,
            turnSignals: 1,
            laneChanges: 1,
        });
        expect(visibleFrame(SCENE, off("showSolidLineAlerts")).solidLines).toBeUndefined();
        expect(visibleFrame(SCENE, off("showLaneChangePaths")).turnSignals![0]!.laneChange).toBeUndefined();
        expect(shownManeuvers(SCENE, off("showTurnSignals"))).toEqual({
            solidLines: 1,
            turnSignals: 0,
            laneChanges: 1,
        });
        const none = { ...off("showTurnSignals"), showLaneChangePaths: false };
        expect(visibleFrame(SCENE, none).turnSignals).toBeUndefined();
    });
});

describe("maneuver timeline", () => {
    it("moves lines, lamps and paths between samples", () => {
        const timeline = createTimeline(
            analysis([SCENE, frame(1.5, { solidLines: [line(20)], turnSignals: [signal(20)] })]),
        );
        const mid = frameAt(timeline, 1.25)!;
        expect(mid.solidLines![0]!.points[0]).toEqual([310, 500]);
        expect(mid.solidLines![0]!.crossingBox).toEqual([340, 400, 80, 40]);
        expect(mid.turnSignals![0]!.blinkerBox).toEqual([415, 340, 24, 16]);
        expect(mid.turnSignals![0]!.laneChange!.pathPoints[0]).toEqual([490, 420]);
    });

    it("keeps an ending signal on its vehicle", () => {
        const timeline = createTimeline(
            analysis([frame(1, { vehicles: [car()], turnSignals: [signal()] }), frame(1.5, { vehicles: [car(40)] })]),
        );
        expect(frameAt(timeline, 1.125)!.turnSignals![0]!.blinkerBox[0]).toBeCloseTo(415);
        expect(frameAt(timeline, 1.4)!.turnSignals).toEqual([]);
    });
});

describe("drawing maneuvers", () => {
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
        signLabels: {},
        speedLabel: "{speed}",
        maneuverLabels: { left: "LEFT", right: "RIGHT", hazard: "HAZARD" },
        fontFamily: "sans-serif",
    };
    const place = { x: 0, y: 0, scaleX: 1, scaleY: 1, width: 1000, height: 500 };
    const scale = { line: 2, font: 12 };

    function draw(source: AnalysisFrame, settings: Partial<AnalysisSettings> = {}, at = place) {
        const painted = new Set<string>();
        const texts: string[] = [];
        const rects: number[][] = [];
        let calls = 0;
        const state: Record<string | symbol, unknown> = {};
        const ctx = new Proxy(state, {
            get(target, key) {
                if (key in target) return target[key];
                if (key === "fill" || key === "stroke") {
                    return () => {
                        calls += 1;
                        painted.add(String(target[key === "fill" ? "fillStyle" : "strokeStyle"]).slice(0, 7));
                    };
                }
                if (key === "fillText") return (text: string) => texts.push(text);
                if (key === "rect") return (...rect: number[]) => rects.push(rect);
                if (key === "measureText") return () => ({ width: 30 });
                if (key === "createLinearGradient") {
                    return () => {
                        let first = "";
                        return {
                            addColorStop: (_: number, color: string) => {
                                first ||= color;
                            },
                            toString: () => first,
                        };
                    };
                }
                return () => {};
            },
        }) as unknown as AnalysisContext;
        const drawn = drawAnalysisFrame(
            ctx,
            source,
            at,
            { ...paint, settings: { ...paint.settings, ...settings } },
            scale,
        );
        return { drawn, painted, texts, rects, calls };
    }

    it("paints each hint in its color", () => {
        const r = draw(SCENE);
        expect(r.drawn).toBe(3);
        for (const key of ["solidLines", "laneChanges", "turnSignals"] as const) {
            expect(r.painted.has(colors[key]), key).toBe(true);
        }
        expect(r.rects).toContainEqual([330, 400, 80, 40]);
        expect(r.texts).toEqual(["LEFT"]);
        expect(draw(frame(1, { solidLines: [line(0, "warning")] })).painted.has(colors.solidLineWarning)).toBe(true);
    });

    it("paints nothing of a switched-off kind", () => {
        const cases = [
            ["showSolidLineAlerts", "solidLines"],
            ["showTurnSignals", "turnSignals"],
            ["showLaneChangePaths", "laneChanges"],
        ] as const;
        for (const [toggle, key] of cases) {
            const r = draw(SCENE, { [toggle]: false });
            expect(r.drawn, toggle).toBe(2);
            expect(r.painted.has(colors[key]), toggle).toBe(false);
        }
        const none = draw(SCENE, { showSolidLineAlerts: false, showTurnSignals: false, showLaneChangePaths: false });
        expect([none.drawn, none.calls, none.texts.length]).toEqual([0, 0, 0]);
        expect(draw(frame(1, { turnSignals: [signal(0, { isActive: false })] })).calls).toBe(0);
    });

    it("replaces the lane line it follows only while shown", () => {
        const lanes = [{ id: "l1", direction: "same" as const, points: line().points }];
        const both = frame(1, { lanes, solidLines: [line(0, "normal")] });
        expect(draw(both).painted.has(colors["lane-same"])).toBe(false);
        expect(draw(both, { showSolidLineAlerts: false }).painted.has(colors["lane-same"])).toBe(true);
    });

    it("labels hazard lights once and swaps sides in a mirrored view", () => {
        const hazard = frame(1, {
            turnSignals: [
                signal(0, { direction: "hazard" }),
                signal(0, { id: "ts2", direction: "hazard", blinkerBox: [530, 340, 24, 16] }),
            ],
        });
        expect(draw(hazard).texts).toEqual(["HAZARD"]);
        expect(draw(SCENE, {}, { ...place, x: 1000, scaleX: -1 }).texts).toEqual(["RIGHT"]);
    });
});
