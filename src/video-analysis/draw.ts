// Paints one frame of the video analysis. The player overlay and the export
// share this, so it needs no DOM.

import { circlePath, measureTextWidth, roundRectPath } from "../transcode/canvas-draw.js";
import { type AnalysisColors, type AnalysisSettings, isHexColor, visibleFrame } from "./settings.js";
import type { AnalysisBox, AnalysisFrame, AnalysisPoint, DetectedLane, LightState, RoadGeometry } from "./types.js";

export type AnalysisContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * Where the analysis frame lies on the canvas: canvas x = x + frameX * scaleX,
 * and likewise for y. A negative scale mirrors that axis.
 */
export interface FramePlacement {
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
}

/** Everything needed to paint, as plain data that also reaches a worker. */
export interface AnalysisPaint {
    settings: AnalysisSettings;
    colors: AnalysisColors;
    /** Shade that keeps the lines visible on bright footage. */
    halo: string;
    labelBackground: string;
    labelText: string;
    /** Fill of the dot that shows a traffic light's state. */
    lightColors: Record<Exclude<LightState, "unknown">, string>;
    /** Display text per sign label. Other labels are shown as they are. */
    signLabels: Record<string, string>;
    /** Display text for `speed_<n>` labels; `{speed}` stands for the number. */
    speedLabel: string;
    fontFamily: string;
}

export interface AnalysisScale {
    /** Width of a box line in canvas pixels. */
    line: number;
    /** Font size of labels in canvas pixels; 0 leaves labels out. */
    font: number;
}

type Point = readonly [number, number];
type Paint = string | CanvasGradient;

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

const LAMPS = ["red", "yellow", "green"] as const;
/** Width of a lane ribbon at its far end, as a share of its near end. */
const FAR_TAPER = 0.3;
const RIBBON_STEPS = 24;
const DASHES = 5;

/** Paints the visible part of `frame`. Returns how many objects and lanes were drawn. */
export function drawAnalysisFrame(
    ctx: AnalysisContext,
    source: AnalysisFrame,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): number {
    const frame = visibleFrame(source, paint.settings);
    const { colors } = paint;
    let drawn = 0;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    const own = ownLane(frame.lanes);
    if (own) drawLaneArea(ctx, own, place, colors["lane-same"]);
    for (const lane of frame.lanes) {
        drawRoadGeometry(ctx, lane, place, colors[`lane-${lane.direction}`], paint.halo, scale.line * 3.2);
        drawn += 1;
    }

    // Nearer road users stand lower in the frame and cover those behind them.
    const roadUsers = [
        ...frame.vehicles.map((item) => ({ box: item.box, color: colors[`vehicle-${item.type}`] })),
        ...frame.cyclists.map((item) => ({ box: item.box, color: colors.cyclists })),
        ...frame.pedestrians.map((item) => ({ box: item.box, color: colors.pedestrians })),
    ].sort((a, b) => a.box[1] + a.box[3] - (b.box[1] + b.box[3]));
    for (const { box, color } of roadUsers) {
        drawRoadUser(ctx, placeBox(box, place), color, paint.halo, scale.line, place.scaleY < 0);
        drawn += 1;
    }

    for (const sign of frame.trafficSigns) {
        const rect = placeBox(sign.box, place);
        drawSignal(ctx, rect, colors.trafficSigns, paint.halo, scale.line);
        if (sign.label && scale.font > 0) {
            drawLabel(ctx, rect, signText(sign.label, paint), colors.trafficSigns, paint, scale);
        }
        drawn += 1;
    }
    for (const light of frame.trafficLights) {
        const rect = placeBox(light.box, place);
        drawSignal(ctx, rect, colors.trafficLights, paint.halo, scale.line);
        if (light.state !== "unknown") drawLamps(ctx, rect, light.state, paint, scale);
        drawn += 1;
    }
    ctx.restore();
    return drawn;
}

export function signText(label: string, paint: Pick<AnalysisPaint, "signLabels" | "speedLabel">): string {
    if (Object.hasOwn(paint.signLabels, label)) return paint.signLabels[label]!;
    const speed = /^speed_(\d{1,3})$/.exec(label);
    if (speed) return paint.speedLabel.replace("{speed}", speed[1]!);
    return label.replace(/_/g, " ");
}

function placeBox([x, y, w, h]: AnalysisBox, place: FramePlacement): Rect {
    const ax = place.x + x * place.scaleX;
    const ay = place.y + y * place.scaleY;
    const bx = ax + w * place.scaleX;
    const by = ay + h * place.scaleY;
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

function placePoint([x, y]: AnalysisPoint, place: FramePlacement): Point {
    return [place.x + x * place.scaleX, place.y + y * place.scaleY];
}

/** `color` at `alpha`. Colors other than six hex digits stay opaque. */
function fade(color: string, alpha: number): string {
    if (!isHexColor(color)) return color;
    const byte = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
    return `${color}${byte.toString(16).padStart(2, "0")}`;
}

function gradient(ctx: AnalysisContext, from: Point, to: Point, color: string, stops: Point[]): Paint {
    if (!isHexColor(color) || (from[0] === to[0] && from[1] === to[1])) return color;
    const fill = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
    for (const [at, alpha] of stops) fill.addColorStop(at, fade(color, alpha));
    return fill;
}

function fillPath(ctx: AnalysisContext, style: Paint, alpha = 1): void {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = style;
    ctx.fill();
    ctx.globalAlpha = 1;
}

function strokePath(ctx: AnalysisContext, style: Paint, width: number, alpha = 1): void {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    ctx.stroke();
    ctx.globalAlpha = 1;
}

/** A soft glow in the line's own color over a faint shade. */
function glowStroke(ctx: AnalysisContext, color: string, halo: string, width: number): void {
    strokePath(ctx, halo, width * 1.8, 0.45);
    strokePath(ctx, color, width * 3, 0.18);
    strokePath(ctx, color, width);
}

/** Distant objects get finer lines. */
function lineFor(rect: Rect, line: number): number {
    return line * Math.min(1.25, Math.max(0.75, Math.min(rect.w, rect.h) / (line * 25)));
}

/** A translucent body that rises from the ground, held by brackets at its corners. */
function drawRoadUser(
    ctx: AnalysisContext,
    rect: Rect,
    color: string,
    halo: string,
    base: number,
    isUpsideDown: boolean,
): void {
    const { x, y, w, h } = rect;
    const line = lineFor(rect, base);
    const side = Math.min(w, h);
    const radius = Math.min(side * 0.14, line * 5);
    const ground = isUpsideDown ? y : y + h;
    const roof = isUpsideDown ? y + h : y;

    roundRectPath(ctx, x, y, w, h, radius);
    const body = gradient(ctx, [x, ground], [x, roof], color, [
        [0, 0.45],
        [0.5, 0.16],
        [1, 0.06],
    ]);
    fillPath(ctx, body, body === color ? 0.15 : 1);
    strokePath(ctx, color, line * 0.75, 0.65);

    const arm = Math.max(radius, Math.min(side * 0.3, line * 12));
    ctx.beginPath();
    for (const [cx, dx] of [
        [x, 1],
        [x + w, -1],
    ] as const) {
        for (const [cy, dy] of [
            [y, 1],
            [y + h, -1],
        ] as const) {
            ctx.moveTo(cx, cy + dy * arm);
            ctx.arcTo(cx, cy, cx + dx * arm, cy, radius);
            ctx.lineTo(cx + dx * arm, cy);
        }
    }
    glowStroke(ctx, color, halo, line * 1.35);

    ctx.beginPath();
    ctx.moveTo(x + radius, ground);
    ctx.lineTo(x + w - radius, ground);
    strokePath(ctx, color, line * 1.5);
}

function drawSignal(ctx: AnalysisContext, rect: Rect, color: string, halo: string, base: number): void {
    const line = lineFor(rect, base);
    roundRectPath(ctx, rect.x, rect.y, rect.w, rect.h, Math.min(Math.min(rect.w, rect.h) * 0.22, line * 5));
    fillPath(ctx, color, 0.14);
    glowStroke(ctx, color, halo, line);
}

/** A small signal beside the light with its lamp lit. */
function drawLamps(
    ctx: AnalysisContext,
    rect: Rect,
    state: Exclude<LightState, "unknown">,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): void {
    const radius = Math.max(scale.line * 1.8, scale.font * 0.32);
    const step = radius * 2.7;
    const width = radius * 3.2;
    const height = step * 3 + radius * 0.6;
    const left = rect.x + rect.w + scale.line * 2.5;
    roundRectPath(ctx, left, rect.y, width, height, width / 2);
    fillPath(ctx, paint.labelBackground);
    LAMPS.forEach((lamp, i) => {
        const cx = left + width / 2;
        const cy = rect.y + radius * 0.3 + step * (i + 0.5);
        if (lamp !== state) {
            circlePath(ctx, cx, cy, radius * 0.8);
            fillPath(ctx, paint.labelText, 0.18);
            return;
        }
        circlePath(ctx, cx, cy, radius * 1.7);
        fillPath(ctx, paint.lightColors[lamp], 0.3);
        circlePath(ctx, cx, cy, radius * 1.1);
        fillPath(ctx, paint.lightColors[lamp]);
    });
}

function drawLabel(
    ctx: AnalysisContext,
    rect: Rect,
    text: string,
    color: string,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): void {
    ctx.font = `600 ${scale.font}px ${paint.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const pad = scale.font * 0.6;
    const height = scale.font * 1.6;
    const width = measureTextWidth(ctx, text) + pad * 2;
    const gap = scale.line * 2.5;
    const above = rect.y - height - gap;
    const top = above >= 0 ? above : rect.y + rect.h + gap;
    const left = Math.max(0, rect.x + (rect.w - width) / 2);
    roundRectPath(ctx, left, top, width, height, height / 2);
    fillPath(ctx, paint.labelBackground);
    strokePath(ctx, color, scale.line * 0.7, 0.9);
    ctx.fillStyle = paint.labelText;
    ctx.fillText(text, left + pad, top + height / 2);
}

/** The points from near to far. */
function nearFirst(lane: RoadGeometry): readonly AnalysisPoint[] {
    const first = lane.points[0]!;
    const last = lane.points[lane.points.length - 1]!;
    return first[1] >= last[1] ? lane.points : [...lane.points].reverse();
}

/**
 * The two lines that bound the own lane: the innermost pair of same-direction
 * lines that open toward the camera on opposite sides.
 */
function ownLane(lanes: readonly DetectedLane[]): [readonly AnalysisPoint[], readonly AnalysisPoint[]] | null {
    let left: readonly AnalysisPoint[] | null = null;
    let right: readonly AnalysisPoint[] | null = null;
    for (const lane of lanes) {
        if (lane.direction !== "same" || lane.shape === "polygon" || lane.points.length < 2) continue;
        const points = nearFirst(lane);
        const near = points[0]![0];
        const lean = near - points[points.length - 1]![0];
        if (lean < 0 && (!left || near > left[0]![0])) left = points;
        if (lean > 0 && (!right || near < right[0]![0])) right = points;
    }
    return left && right && left[0]![0] < right[0]![0] ? [left, right] : null;
}

function xOn(points: readonly AnalysisPoint[], y: number): number {
    for (let i = 1; i < points.length; i += 1) {
        const [ax, ay] = points[i - 1]!;
        const [bx, by] = points[i]!;
        if (y >= by || i === points.length - 1) {
            const share = ay === by ? 0 : Math.min(1, Math.max(0, (ay - y) / (ay - by)));
            return ax + (bx - ax) * share;
        }
    }
    return points[0]![0];
}

function drawLaneArea(
    ctx: AnalysisContext,
    [left, right]: [readonly AnalysisPoint[], readonly AnalysisPoint[]],
    place: FramePlacement,
    color: string,
): void {
    const near = Math.min(left[0]![1], right[0]![1]);
    const far = Math.max(left[left.length - 1]![1], right[right.length - 1]![1]);
    if (near <= far) return;
    const edge = (points: readonly AnalysisPoint[]): Point[] =>
        Array.from({ length: 9 }, (_, i) => {
            const y = near + ((far - near) * i) / 8;
            return placePoint([xOn(points, y), y], place);
        });
    const a = edge(left);
    const b = edge(right);
    trace(ctx, [...a, ...[...b].reverse()]);
    ctx.closePath();
    const fill = gradient(ctx, [0, a[0]![1]], [0, a[8]![1]], color, [
        [0, 0],
        [0.2, 0.26],
        [0.65, 0.12],
        [1, 0],
    ]);
    fillPath(ctx, fill, fill === color ? 0.15 : 1);
}

function trace(ctx: AnalysisContext, points: readonly Point[]): void {
    ctx.beginPath();
    points.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
}

/** Paints a line as a ribbon that narrows and fades with distance, or an area as a tinted shape. */
function drawRoadGeometry(
    ctx: AnalysisContext,
    geometry: RoadGeometry,
    place: FramePlacement,
    color: string,
    halo: string,
    width: number,
): void {
    if (geometry.points.length < 2) return;
    if (geometry.shape === "polygon") {
        trace(
            ctx,
            geometry.points.map((point) => placePoint(point, place)),
        );
        ctx.closePath();
        fillPath(ctx, color, 0.28);
        if (geometry.style === "dashed") ctx.setLineDash([width, width]);
        glowStroke(ctx, color, halo, width * 0.5);
        ctx.setLineDash([]);
        return;
    }
    const path = nearFirst(geometry).map((point) => placePoint(point, place));
    const along = walker(path);
    if (along.length <= 0) return;
    const near = path[0]!;
    const far = path[path.length - 1]!;
    const fill = gradient(ctx, near, far, color, [
        [0, 0.95],
        [0.65, 0.85],
        [1, 0.25],
    ]);
    const pieces: Point[] = [];
    if (geometry.style === "dashed") {
        // Dashes shorten with distance, as on the road.
        let at = 0;
        let size = (1 - 0.75) / (1 - 0.75 ** DASHES);
        for (let i = 0; i < DASHES; i += 1) {
            pieces.push([at, Math.min(1, at + size * 0.6)]);
            at += size;
            size *= 0.75;
        }
    } else pieces.push([0, 1]);

    const outline = (grow: number): void => {
        ctx.beginPath();
        for (const [from, to] of pieces) ribbon(ctx, along.at, from, to, width * grow);
    };
    outline(1.5);
    fillPath(ctx, halo, 0.3);
    outline(2.6);
    fillPath(ctx, fill, 0.2);
    outline(1);
    fillPath(ctx, fill);
}

function ribbon(
    ctx: AnalysisContext,
    at: (share: number) => { x: number; y: number; nx: number; ny: number },
    from: number,
    to: number,
    width: number,
): void {
    const steps = Math.max(2, Math.ceil((to - from) * RIBBON_STEPS));
    const back: Point[] = [];
    for (let i = 0; i <= steps; i += 1) {
        const share = from + ((to - from) * i) / steps;
        const { x, y, nx, ny } = at(share);
        const half = (width * (1 + (FAR_TAPER - 1) * share)) / 2;
        if (i === 0) ctx.moveTo(x + nx * half, y + ny * half);
        else ctx.lineTo(x + nx * half, y + ny * half);
        back.push([x - nx * half, y - ny * half]);
    }
    for (let i = back.length - 1; i >= 0; i -= 1) ctx.lineTo(back[i]![0], back[i]![1]);
    ctx.closePath();
}

/** Looks up the position and normal at a share of a path's length. */
function walker(path: readonly Point[]) {
    const ends = [0];
    for (let i = 1; i < path.length; i += 1) {
        ends.push(ends[i - 1]! + Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]));
    }
    const length = ends[ends.length - 1]!;
    const at = (share: number) => {
        const d = share * length;
        let i = 1;
        while (i < path.length - 1 && ends[i]! < d) i += 1;
        const [ax, ay] = path[i - 1]!;
        const [bx, by] = path[i]!;
        const span = ends[i]! - ends[i - 1]!;
        const k = span > 0 ? (d - ends[i - 1]!) / span : 0;
        const nx = span > 0 ? -(by - ay) / span : 0;
        const ny = span > 0 ? (bx - ax) / span : 0;
        return { x: ax + (bx - ax) * k, y: ay + (by - ay) * k, nx, ny };
    };
    return { length, at };
}
