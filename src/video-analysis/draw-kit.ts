// Canvas helpers shared by the renderers of the video analysis.

import { isHexColor } from "./settings.js";
import type { AnalysisBox, AnalysisPoint, RoadGeometry } from "./types.js";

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
    /** Size of the analysis frame. Without it, cuboids recede only toward known lanes. */
    width?: number;
    height?: number;
}

export interface AnalysisScale {
    /** Width of a box line in canvas pixels. */
    line: number;
    /** Font size of labels in canvas pixels; 0 leaves labels out. */
    font: number;
}

export type Point = readonly [number, number];
export type Paint = string | CanvasGradient;

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Width of a lane ribbon at its far end, as a share of its near end. */
const FAR_TAPER = 0.3;
const RIBBON_STEPS = 24;
const DASHES = 5;

export function placeBox([x, y, w, h]: AnalysisBox, place: FramePlacement): Rect {
    const ax = place.x + x * place.scaleX;
    const ay = place.y + y * place.scaleY;
    const bx = ax + w * place.scaleX;
    const by = ay + h * place.scaleY;
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

export function placePoint([x, y]: AnalysisPoint, place: FramePlacement): Point {
    return [place.x + x * place.scaleX, place.y + y * place.scaleY];
}

/** `color` at `alpha`. Colors other than six hex digits stay opaque. */
export function fade(color: string, alpha: number): string {
    if (!isHexColor(color)) return color;
    const byte = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
    return `${color}${byte.toString(16).padStart(2, "0")}`;
}

export function gradient(ctx: AnalysisContext, from: Point, to: Point, color: string, stops: Point[]): Paint {
    if (!isHexColor(color) || (from[0] === to[0] && from[1] === to[1])) return color;
    const fill = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
    for (const [at, alpha] of stops) fill.addColorStop(at, fade(color, alpha));
    return fill;
}

export function fillPath(ctx: AnalysisContext, style: Paint, alpha = 1): void {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = style;
    ctx.fill();
    ctx.globalAlpha = 1;
}

export function strokePath(ctx: AnalysisContext, style: Paint, width: number, alpha = 1): void {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    ctx.stroke();
    ctx.globalAlpha = 1;
}

/** A soft glow in the line's own color over a faint shade. */
export function glowStroke(ctx: AnalysisContext, color: string, halo: string, width: number): void {
    strokePath(ctx, halo, width * 1.8, 0.45);
    strokePath(ctx, color, width * 3, 0.18);
    strokePath(ctx, color, width);
}

/** Distant objects get finer lines. */
export function lineFor(rect: Rect, line: number): number {
    return line * Math.min(1.25, Math.max(0.75, Math.min(rect.w, rect.h) / (line * 25)));
}

/** The points from near to far. */
export function nearFirst(lane: Pick<RoadGeometry, "points">): readonly AnalysisPoint[] {
    const first = lane.points[0]!;
    const last = lane.points[lane.points.length - 1]!;
    return first[1] >= last[1] ? lane.points : [...lane.points].reverse();
}

export function trace(ctx: AnalysisContext, points: readonly Point[]): void {
    ctx.beginPath();
    points.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
}

/** Paints a line as a ribbon that narrows and fades with distance, or an area as a tinted shape. */
export function drawRoadGeometry(
    ctx: AnalysisContext,
    geometry: Pick<RoadGeometry, "points" | "shape" | "style">,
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
export function walker(path: readonly Point[]) {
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
