import { describe, expect, it } from "vitest";

import type { CameraFlip } from "../camera-flip.js";
import { sliceTripChannelForRange } from "../export-range.js";
import type { VideoSample } from "../mediabunny.js";
import { groupTrips } from "../trips.js";
import { drawAnalysisFrame, type FramePlacement } from "../video-analysis/draw.js";
import { createTimeline, frameAt } from "../video-analysis/timeline.js";
import type { AnalysisBox, AnalysisFrame, VideoAnalysis } from "../video-analysis/types.js";
import {
    analysisForSegment,
    analysisOverlayAt,
    analysisPlacement,
    analysisScale,
    buildAnalysisBurnIn,
    paintAnalysisAt,
    trimTimeline,
} from "./analysis-overlay.js";
import { testAnalysis, testCandidate, testFrame, testPaint } from "./analysis-test-helpers.js";
import { type CompositionFrame, type CropRect, drawCameraComposition, drawMain, type PictureView } from "./compose.js";

type Rect = [x: number, y: number, w: number, h: number];

interface Transform {
    x: number;
    y: number;
    sx: number;
    sy: number;
}

function union(a: Rect | null, b: Rect): Rect {
    if (!a) return b;
    const x = Math.min(a[0], b[0]);
    const y = Math.min(a[1], b[1]);
    return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
}

/**
 * Records where things are painted, in canvas pixels through translate and
 * scale. It accepts any canvas call the shared renderer may make.
 */
function recordingCanvas() {
    let transform: Transform = { x: 0, y: 0, sx: 1, sy: 1 };
    const stack: Transform[] = [];
    let path: Rect | null = null;
    const clips: Rect[] = [];
    const log: string[] = [];
    const map = (x: number, y: number, w: number, h: number): Rect => {
        const ax = transform.x + x * transform.sx;
        const ay = transform.y + y * transform.sy;
        const bx = ax + w * transform.sx;
        const by = ay + h * transform.sy;
        return [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
    };
    const point = (x: number, y: number) => {
        path = union(path, map(x, y, 0, 0));
    };
    const area = (x: number, y: number, w: number, h: number) => {
        path = union(path, map(x, y, w, h));
    };
    const outlines: Rect[] = [];
    const note = (entry: string) => {
        if (entry !== "box" || log.at(-1) !== "box") log.push(entry);
    };
    const paint = () => {
        if (path) outlines.push(path);
        note("box");
    };
    const gradient = () => ({ addColorStop: () => {} });
    const ctx: Record<string | symbol, unknown> = {
        canvas: {},
        lineWidth: 1,
        globalAlpha: 1,
        font: "",
        letterSpacing: "0px",
        save: () => stack.push({ ...transform }),
        restore: () => {
            transform = stack.pop() ?? transform;
        },
        translate: (x: number, y: number) => {
            transform = { ...transform, x: transform.x + x * transform.sx, y: transform.y + y * transform.sy };
        },
        scale: (x: number, y: number) => {
            transform = { ...transform, sx: transform.sx * x, sy: transform.sy * y };
        },
        beginPath: () => {
            path = null;
        },
        moveTo: point,
        lineTo: point,
        arcTo: (x1: number, y1: number, x2: number, y2: number) => {
            point(x1, y1);
            point(x2, y2);
        },
        arc: (x: number, y: number, r: number) => area(x - r, y - r, r * 2, r * 2),
        rect: area,
        roundRect: area,
        clip: () => {
            if (path) clips.push(path);
        },
        stroke: paint,
        fill: paint,
        strokeRect: (x: number, y: number, w: number, h: number) => {
            outlines.push(map(x, y, w, h));
            note("box");
        },
        fillRect: () => note("fill"),
        createLinearGradient: gradient,
        createRadialGradient: gradient,
        measureText: () => ({ width: 40 }),
    };
    const tolerant = new Proxy(ctx, { get: (target, key) => (key in target ? target[key] : () => {}) });
    /** Bounds of everything outlined since the last call. */
    const takeOutline = (): Rect | undefined => {
        const bounds = outlines.reduce<Rect | null>(union, null);
        outlines.length = 0;
        return bounds ?? undefined;
    };
    return { ctx: tolerant as unknown as CanvasRenderingContext2D, clips, log, map, takeOutline };
}

/** A decoded picture that remembers where each source point lands. */
function fakeSample(canvas: ReturnType<typeof recordingCanvas>, width: number, height: number, name = "video") {
    let locate: (x: number, y: number) => [number, number] = () => [0, 0];
    const sample: CompositionFrame = {
        displayWidth: width,
        displayHeight: height,
        format: "I420",
        draw: (_ctx, sx, sy, sw, sh, dx, dy, dw, dh) => {
            canvas.log.push(name);
            const [x0, y0] = canvas.map(dx, dy, 0, 0);
            const [x1, y1] = canvas.map(dx + dw, dy + dh, 0, 0);
            locate = (x, y) => [x0 + ((x - sx) / sw) * (x1 - x0), y0 + ((y - sy) / sh) * (y1 - y0)];
        },
    };
    return { sample, locate: (x: number, y: number) => locate(x, y) };
}

function expectRect(actual: Rect | undefined, expected: Rect): void {
    expect(actual).toBeDefined();
    expected.forEach((value, i) => {
        expect(actual![i]).toBeCloseTo(value, 4);
    });
}

/**
 * What the shared renderer paints for a frame placed as expected. Comparing
 * with it keeps these tests independent of how that renderer is styled.
 */
function reference(frame: AnalysisFrame | null, place: FramePlacement, side: number, share = 1): Rect {
    const canvas = recordingCanvas();
    const sized = { ...place, width: 1000, height: 500 };
    drawAnalysisFrame(canvas.ctx, frame!, sized, testPaint(), analysisScale(side, share));
    return canvas.takeOutline()!;
}

function singleBox(box: AnalysisBox, width = 1000, height = 500): VideoAnalysis {
    return { videoId: "one", fps: 30, width, height, frames: [testFrame(0, box)] };
}

const FULL: CropRect = { xPct: 0, yPct: 0, wPct: 1, hPct: 1 };
const AS_IS: FramePlacement = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

/** The outline of the moving test analysis at `fileSec`, unscaled. */
function movingAt(fileSec: number): Rect {
    return reference(frameAt(createTimeline(testAnalysis(60)), fileSec), AS_IS, 500);
}

describe("buildAnalysisBurnIn", () => {
    it("returns null when no slice of the range has analysis", () => {
        const first = testCandidate("front", 1000, 60);
        const second = testCandidate("front", 1060, 60);
        const trip = groupTrips([first, second])[0]!;
        const analysisOf = (file: File) => (file === second.file ? testAnalysis(60) : null);
        expect(buildAnalysisBurnIn(trip, ["front"], 0, 30, analysisOf, testPaint, "latin")).toBeNull();
    });

    it("follows the drivable area toggle chosen in the player", () => {
        const trip = groupTrips([testCandidate("front", 1000, 60)])[0]!;
        const frame: AnalysisFrame = {
            ...testFrame(0, [0, 0, 10, 10]),
            pedestrians: [],
            drivableArea: [
                [0, 500],
                [500, 250],
                [1000, 500],
            ],
        };
        const analysis: VideoAnalysis = { videoId: "one", fps: 30, width: 1000, height: 500, frames: [frame] };
        const burned = (showDrivableArea: boolean): Rect | undefined => {
            const paint = testPaint();
            paint.settings = { ...paint.settings, showDrivableArea };
            const burnIn = structuredClone(
                buildAnalysisBurnIn(
                    trip,
                    ["front"],
                    0,
                    30,
                    () => analysis,
                    () => paint,
                    "latin",
                )!,
            );
            const segment = analysisForSegment(burnIn, "front", sliceTripChannelForRange(trip, "front", 0, 30)[0]!);
            const canvas = recordingCanvas();
            analysisOverlayAt(burnIn, segment, 0, 1000, 500)!(canvas.ctx, {
                source: FULL,
                dest: { x: 0, y: 0, w: 1000, h: 500 },
            });
            return canvas.takeOutline();
        };
        expectRect(burned(true), [0, 250, 1000, 250]);
        expect(burned(false)).toBeUndefined();
    });

    it("maps content time to the file time of each slice", () => {
        const first = testCandidate("front", 1000, 60);
        // A pause before the second file takes no room on the content axis.
        const second = testCandidate("front", 1090, 60);
        const trip = groupTrips([first, second], 120)[0]!;
        const burnIn = buildAnalysisBurnIn(trip, ["front"], 50, 70, () => testAnalysis(60), testPaint, "latin")!;
        const cloned = structuredClone(burnIn);
        const segments = sliceTripChannelForRange(trip, "front", 50, 70);
        expect(segments).toHaveLength(2);

        const boxAt = (index: number, contentSec: number): Rect | undefined => {
            const canvas = recordingCanvas();
            const segment = analysisForSegment(cloned, "front", segments[index]!);
            analysisOverlayAt(cloned, segment, contentSec, 1000, 500)!(canvas.ctx, {
                source: FULL,
                dest: { x: 0, y: 0, w: 1000, h: 500 },
            });
            return canvas.takeOutline();
        };
        expect(movingAt(55)[0]).toBeGreaterThan(movingAt(5)[0]);
        expectRect(boxAt(0, 55), movingAt(55));
        expectRect(boxAt(1, 65), movingAt(5));
        expectRect(boxAt(1, 65.5), movingAt(5.5));
    });

    it("follows explicit media offsets", () => {
        const candidate = testCandidate("front", 1000, 60);
        const trip = groupTrips([candidate])[0]!;
        trip.frames[0]!.mediaOffsetSec = { front: 20 };
        const burnIn = buildAnalysisBurnIn(trip, ["front"], 5, 10, () => testAnalysis(60), testPaint, "latin")!;
        const segment = analysisForSegment(burnIn, "front", sliceTripChannelForRange(trip, "front", 5, 10)[0]!);
        const canvas = recordingCanvas();
        analysisOverlayAt(burnIn, segment, 6, 1000, 500)!(canvas.ctx, {
            source: FULL,
            dest: { x: 0, y: 0, w: 1000, h: 500 },
        });
        expectRect(canvas.takeOutline(), movingAt(26));
    });

    it("keeps cameras apart and snapshots the paint", () => {
        const front = testCandidate("front", 1000, 60);
        const rear = testCandidate("rear", 1000, 60);
        const trip = groupTrips([front, rear])[0]!;
        const paint = testPaint();
        const burnIn = buildAnalysisBurnIn(
            trip,
            ["front", "rear"],
            0,
            10,
            (file) => (file === rear.file ? testAnalysis(60) : null),
            () => paint,
            "latin",
        )!;
        paint.settings.showPedestrians = false;
        expect(burnIn.paint.settings.showPedestrians).toBe(true);
        expect(analysisForSegment(burnIn, "front", sliceTripChannelForRange(trip, "front", 0, 10)[0]!)).toBeNull();
        expect(analysisForSegment(burnIn, "rear", sliceTripChannelForRange(trip, "rear", 0, 10)[0]!)).not.toBeNull();
    });
});

describe("trimTimeline", () => {
    it("answers like the whole timeline inside the range", () => {
        const analysis = testAnalysis(100);
        const sparse = { ...analysis, frames: analysis.frames.filter((frame) => frame.t < 40 || frame.t > 60) };
        const whole = createTimeline(sparse);
        for (const [from, to] of [
            [0, 5],
            [20.5, 30.5],
            [45, 55],
            [58, 70],
            [95, 100],
        ] as const) {
            const trimmed = trimTimeline(whole, from, to);
            expect(trimmed.frames.length).toBeLessThan(whole.frames.length);
            for (let t = from - 0.5; t <= to + 0.5; t += 0.25) {
                expect(frameAt(trimmed, t), `at ${t}`).toEqual(frameAt(whole, t));
            }
        }
    });
});

describe("painting through the composition", () => {
    const box: AnalysisBox = [400, 200, 100, 50];
    const crop: CropRect = { xPct: 0.2, yPct: 0.1, wPct: 0.6, hPct: 0.8 };
    const cases: [string, CropRect | null, CameraFlip | undefined, number, number][] = [
        ["the full frame", null, undefined, 2000, 1000],
        ["letterbox bars", null, undefined, 1000, 1000],
        ["a crop", crop, undefined, 900, 700],
        ["a horizontal flip", crop, { horizontal: true, vertical: false }, 901, 700],
        ["both flips", crop, { horizontal: true, vertical: true }, 700, 901],
    ];

    for (const [name, view, flip, width, height] of cases) {
        it(`keeps a box on its pixels with ${name}`, () => {
            const canvas = recordingCanvas();
            const { sample, locate } = fakeSample(canvas, 2000, 1000);
            const timeline = createTimeline(singleBox(box));
            drawMain(canvas.ctx, sample as VideoSample, view, width, height, undefined, null, flip, (ctx, picture) => {
                paintAnalysisAt(ctx, timeline, 0, picture, testPaint(), analysisScale(Math.min(width, height)));
            });
            // The sample is twice the size of the analysis frame.
            const [x, y] = locate(0, 0);
            const [right, bottom] = locate(2000, 1000);
            const place = { x, y, scaleX: (right - x) / 1000, scaleY: (bottom - y) / 500 };
            expectRect(canvas.takeOutline(), reference(timeline.frames[0]!, place, Math.min(width, height)));
        });
    }

    it("clips to the picture and paints after privacy patches", () => {
        const canvas = recordingCanvas();
        const { sample } = fakeSample(canvas, 1000, 500);
        const timeline = createTimeline(singleBox(box));
        const patch = { rect: { xPct: 0.1, yPct: 0.1, wPct: 0.1, hPct: 0.1 }, style: "fill" as const };
        drawMain(canvas.ctx, sample as VideoSample, null, 1000, 1000, undefined, [patch], undefined, (ctx, view) => {
            paintAnalysisAt(ctx, timeline, 0, view, testPaint(), analysisScale(1000));
        });
        expect(canvas.log).toEqual(["fill", "video", "fill", "box"]);
        expectRect(canvas.clips[0], [0, 250, 1000, 500]);
    });

    it("paints with the picture's top left corner as the origin", () => {
        const canvas = recordingCanvas();
        const sign = { id: "s", box: [400, 0, 100, 50] as const, confidence: 1, label: "stop" };
        const frame = { ...testFrame(0), pedestrians: [], trafficSigns: [sign] };
        const timeline = createTimeline({ videoId: "s", fps: 30, width: 1000, height: 500, frames: [frame] });
        const view: PictureView = { source: FULL, dest: { x: 100, y: 250, w: 1000, h: 500 } };
        paintAnalysisAt(canvas.ctx, timeline, 0, view, testPaint(), analysisScale(1000));
        const [x, y, w, h] = reference(frame, AS_IS, 1000);
        expectRect(canvas.takeOutline(), [x + 100, y + 250, w, h]);
    });

    it("paints each camera in its tile, below windows over it", () => {
        const canvas = recordingCanvas();
        const front = fakeSample(canvas, 1000, 500, "front");
        const rear = fakeSample(canvas, 1000, 500, "rear");
        const timeline = createTimeline(singleBox(box));
        const painted: (Rect | undefined)[] = [];
        const overlay = (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, view: PictureView) => {
            paintAnalysisAt(ctx, timeline, 0, view, testPaint(), analysisScale(500, 0.5));
            painted.push(canvas.takeOutline());
        };
        drawCameraComposition(
            canvas.ctx,
            [
                { channel: "front", role: "main", overlay: false, x: 0, y: 0, w: 1000, h: 500 },
                { channel: "rear", role: "thumb", overlay: true, x: 600, y: 300, w: 400, h: 200 },
            ],
            {
                front: { sample: front.sample, crop: null, regionBlurs: null, overlay },
                rear: {
                    sample: rear.sample,
                    crop: null,
                    flip: { horizontal: true, vertical: false },
                    regionBlurs: null,
                    overlay,
                },
            },
            null,
            1000,
            500,
        );
        expect(canvas.log).toEqual(["front", "box", "rear", "box"]);
        const frame = timeline.frames[0]!;
        expectRect(painted[0], reference(frame, AS_IS, 500, 0.5));
        expectRect(painted[1], reference(frame, { x: 1000, y: 300, scaleX: -0.4, scaleY: 0.4 }, 500, 0.5));
    });

    it("draws nothing outside the analyzed span", () => {
        const canvas = recordingCanvas();
        const view: PictureView = { source: FULL, dest: { x: 0, y: 0, w: 1000, h: 500 } };
        const timeline = createTimeline(singleBox(box));
        expect(paintAnalysisAt(canvas.ctx, timeline, 30, view, testPaint(), analysisScale(500))).toBe(0);
        expect(canvas.clips).toHaveLength(0);
    });
});

describe("analysisPlacement and analysisScale", () => {
    it("mirrors with a negative scale", () => {
        const place = analysisPlacement(100, 100, {
            source: FULL,
            dest: { x: 10, y: 20, w: 200, h: 200 },
            flip: { horizontal: true, vertical: true },
        });
        expect(place).toEqual({ x: 210, y: 220, scaleX: -2, scaleY: -2 });
    });

    it("scales with the output and drops labels in tiny windows", () => {
        expect(analysisScale(2160).line).toBeCloseTo(analysisScale(1080).line * 2);
        expect(analysisScale(1080, 0.5).line).toBeLessThan(analysisScale(1080).line);
        expect(analysisScale(1080, 0.2).font).toBe(0);
    });
});
