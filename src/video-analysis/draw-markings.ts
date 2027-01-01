// Paints stop, yield and construction lines. The player gives them a layer of
// their own; the export paints them through `drawAnalysisFrame`.

import { measureTextWidth, roundRectPath } from "../transcode/canvas-draw.js";
import type { AnalysisPaint } from "./draw.js";
import {
    type AnalysisContext,
    type AnalysisScale,
    drawRoadGeometry,
    type FramePlacement,
    fillPath,
    glowStroke,
    nearFirst,
    type Point,
    placePoint,
    type Rect,
    strokePath,
    trace,
    walker,
} from "./draw-kit.js";
import { visibleMarkings } from "./marking-settings.js";
import type { AnalysisFrame, ConstructionLine, MarkingGeometry, MarkingKind, StopLine, YieldLine } from "./types.js";

export type MarkingLabels = Record<MarkingKind, string>;

/** Pulses per second of the warning band. It follows the playback time, so scrubbing stays steady. */
const PULSE_HZ = 1.2;
/** Marks along a broken line, in multiples of the line width. */
const MARK_PITCH = 7;
const MAX_MARKS = 24;
const CONTOUR_STEPS = 20;

interface Scene {
    ctx: AnalysisContext;
    place: FramePlacement;
    paint: AnalysisPaint;
    scale: AnalysisScale;
    t: number;
}

interface Tag {
    text: string;
    color: string;
    at: Point;
    /** Distance kept from the line. */
    gap: number;
    /** Higher ranks claim their place first. */
    rank: number;
}

/** Paints the markings the settings let through. Returns how many were drawn. */
export function drawMarkings(
    ctx: AnalysisContext,
    frame: AnalysisFrame,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): number {
    const { stopLines = [], yieldLines = [], constructionLines = [] } = visibleMarkings(frame, paint.settings);
    const drawn = stopLines.length + yieldLines.length + constructionLines.length;
    if (drawn === 0) return 0;
    const scene: Scene = { ctx, place, paint, scale, t: frame.t };
    const tags: Tag[] = [];
    const tag = (kind: MarkingKind, color: string, at: Point, gap: number, rank: number): void => {
        const text = paint.markingLabels?.[kind];
        if (text && scale.font > 0) tags.push({ text, color, at, gap, rank });
    };

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const line of constructionLines) {
        const color = paint.colors.constructionLines;
        const path = drawConstructionLine(scene, line, color);
        if (!path) continue;
        const { x, y } = walker(path).at(0.3);
        tag("constructionLines", color, [x, y], scale.line * 6, (line.hasConflictWithLegacyMarking ? 2e6 : 0) + y);
    }
    for (const line of yieldLines) {
        const color = line.status === "violation" ? paint.colors.yieldLineViolation : paint.colors.yieldLines;
        const width = drawYieldLine(scene, line, color);
        tag(
            "yieldLines",
            color,
            anchorOf(scene, line),
            width + scale.line * 3,
            4e6 + (line.status === "clear" ? 0 : 1),
        );
    }
    for (const line of stopLines) {
        const color = paint.colors.stopLines;
        const reach = drawStopLine(scene, line, color);
        tag("stopLines", color, anchorOf(scene, line), reach + scale.line * 2, 5e6 + (isCrossing(line) ? 1 : 0));
    }
    drawTags(scene, tags);
    ctx.restore();
    return drawn;
}

/** Ids of the lane lines that shown construction lines take the place of. */
export function coveredLanes(frame: AnalysisFrame, paint: AnalysisPaint): string[] {
    return (visibleMarkings(frame, paint.settings).constructionLines ?? []).map((line) => line.id);
}

function isCrossing(line: StopLine): boolean {
    return line.status === "crossed" || line.status === "violation";
}

function placed({ place }: Scene, points: readonly Point[]): Point[] {
    return points.map((point) => placePoint(point, place));
}

/** Lines nearer the camera lie lower in the frame and are drawn heavier. */
function widthOf({ place, scale }: Scene, line: MarkingGeometry): number {
    const height = place.height ?? 0;
    if (height <= 0) return scale.line * 2.5;
    const y = line.points.reduce((sum, p) => sum + p[1], 0) / line.points.length;
    const near = Math.min(1, Math.max(0, (y / height - 0.45) / 0.45));
    return scale.line * (1.6 + 2.2 * near);
}

/** Returns how far the drawing reaches from the line. */
function drawStopLine(scene: Scene, line: StopLine, color: string): number {
    const { ctx, paint, scale } = scene;
    const path = placed(scene, line.points);
    const width = widthOf(scene, line);
    let reach = width;
    if (isCrossing(line)) {
        // Every crossing gets a band; only a violation pulses.
        const isViolation = line.status === "violation";
        const pulse = isViolation ? 0.5 + 0.5 * Math.cos(scene.t * PULSE_HZ * 2 * Math.PI) : 0;
        reach = Math.max(scale.line * 5, width * 2.6) * (1 + 0.25 * pulse);
        drawBand(scene, path, line.shape === "polygon", color, reach, 0.22 + 0.3 * pulse);
    }
    if (line.shape === "polygon") drawArea(scene, path, color, scale.line * 1.2);
    else {
        trace(ctx, path);
        glowStroke(ctx, color, paint.halo, line.status === "violation" ? width * 1.25 : width);
    }
    return reach;
}

/** A translucent strip along the line with slanted stripes. */
function drawBand(scene: Scene, path: Point[], isArea: boolean, color: string, reach: number, alpha: number): void {
    const { ctx, scale } = scene;
    if (isArea) {
        trace(ctx, path);
        ctx.closePath();
        strokePath(ctx, color, reach * 2, alpha);
        fillPath(ctx, color, alpha);
        return;
    }
    const along = walker(path);
    if (along.length <= 0) return;
    trace(ctx, [...offset(path, reach), ...offset(path, -reach).reverse()]);
    ctx.closePath();
    fillPath(ctx, color, alpha);
    strokePath(ctx, color, scale.line * 0.7, 0.8);
    const count = Math.max(2, Math.min(40, Math.round(along.length / (reach * 1.4))));
    const slant = Math.min(0.5 / count, (reach * 0.5) / along.length);
    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
        const mid = (i + 0.5) / count;
        const a = along.at(mid - slant);
        const b = along.at(mid + slant);
        ctx.moveTo(a.x + a.nx * reach, a.y + a.ny * reach);
        ctx.lineTo(b.x - b.nx * reach, b.y - b.ny * reach);
    }
    strokePath(ctx, color, scale.line, alpha + 0.25);
}

function drawArea({ ctx, paint }: Scene, path: Point[], color: string, width: number): void {
    trace(ctx, path);
    ctx.closePath();
    fillPath(ctx, color, 0.3);
    glowStroke(ctx, color, paint.halo, width);
}

function drawYieldLine(scene: Scene, line: YieldLine, color: string): number {
    const { ctx, paint, scale } = scene;
    const path = placed(scene, line.points);
    const width = widthOf(scene, line) * (line.status === "clear" ? 1 : 1.3);
    if (line.shape === "polygon") {
        drawArea(scene, path, color, scale.line * 1.2);
        return width;
    }
    const along = walker(path);
    if (along.length <= 0) return width;
    trace(ctx, path);
    strokePath(ctx, color, width * 3, line.status === "clear" ? 0.16 : 0.28);
    strokePath(ctx, color, scale.line * 0.6, 0.7);

    const count = Math.max(3, Math.min(MAX_MARKS, Math.round(along.length / (width * MARK_PITCH * 0.6))));
    const pitch = along.length / count;
    // Teeth point toward the traffic that has to give way, which is the camera's side.
    const toward = scene.place.scaleY < 0 ? -1 : 1;
    const size = Math.min(width * 1.8, pitch * 0.6);
    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
        const { x, y, nx, ny } = along.at((i + 0.5) / count);
        const tx = ny;
        const ty = -nx;
        const half = pitch * 0.32;
        const flip = ny * toward < 0 ? -1 : 1;
        const dx = nx * flip;
        const dy = ny * flip;
        const corners: Point[] =
            line.type === "shark_teeth"
                ? [
                      [x - tx * half - dx * size * 0.5, y - ty * half - dy * size * 0.5],
                      [x + tx * half - dx * size * 0.5, y + ty * half - dy * size * 0.5],
                      [x + dx * size, y + dy * size],
                  ]
                : [
                      [x - tx * half - dx * width * 0.6, y - ty * half - dy * width * 0.6],
                      [x + tx * half - dx * width * 0.6, y + ty * half - dy * width * 0.6],
                      [x + tx * half + dx * width * 0.6, y + ty * half + dy * width * 0.6],
                      [x - tx * half + dx * width * 0.6, y - ty * half + dy * width * 0.6],
                  ];
        ctx.moveTo(corners[0]![0], corners[0]![1]);
        for (const [cx, cy] of corners.slice(1)) ctx.lineTo(cx, cy);
        ctx.closePath();
    }
    strokePath(ctx, paint.halo, scale.line * 1.2, 0.6);
    fillPath(ctx, color);
    return line.type === "shark_teeth" ? size : width;
}

/** Returns the drawn path from near to far. */
function drawConstructionLine(scene: Scene, line: ConstructionLine, color: string): Point[] | null {
    const { ctx, place, paint, scale } = scene;
    const isArea = line.shape === "polygon";
    const path = placed(scene, isArea ? line.points : nearFirst(line));
    if (!isArea && walker(path).length <= 0) return null;
    if (line.hasConflictWithLegacyMarking && line.conflictZone && line.conflictZone.length >= 3) {
        trace(ctx, placed(scene, line.conflictZone));
        ctx.closePath();
        fillPath(ctx, color, 0.22);
        ctx.setLineDash([scale.line * 3, scale.line * 2.5]);
        strokePath(ctx, color, scale.line * 0.8, 0.8);
        ctx.setLineDash([]);
    }
    drawRoadGeometry(ctx, line, place, color, paint.halo, scale.line * 4.2);
    if (line.hasConflictWithLegacyMarking) {
        const gap = scale.line * 4.5;
        const outline = isArea ? [...path, path[0]!] : path;
        const sides = isArea ? [offset(outline, gap)] : [offset(path, gap, 0.45), offset(path, -gap, 0.45)];
        ctx.beginPath();
        for (const side of sides) {
            side.forEach(([x, y], i) => {
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
        }
        ctx.lineCap = "butt";
        ctx.setLineDash([scale.line * 4, scale.line * 3]);
        strokePath(ctx, paint.halo, scale.line * 2.2, 0.6);
        strokePath(ctx, color, scale.line * 1.2);
        ctx.setLineDash([]);
        ctx.lineCap = "round";
    }
    return path;
}

/** The path moved sideways by `by`, narrowing to the share `taper` at its end. */
function offset(path: readonly Point[], by: number, taper = 1): Point[] {
    const along = walker(path);
    return Array.from({ length: CONTOUR_STEPS + 1 }, (_, i): Point => {
        const share = i / CONTOUR_STEPS;
        const { x, y, nx, ny } = along.at(share);
        const d = by * (1 + (taper - 1) * share);
        return [x + nx * d, y + ny * d];
    });
}

/** The middle of a line across the road, or the top middle of an area. */
function anchorOf(scene: Scene, line: MarkingGeometry): Point {
    const path = placed(scene, line.points);
    if (line.shape === "polygon") {
        const xs = path.map((p) => p[0]);
        return [(Math.min(...xs) + Math.max(...xs)) / 2, Math.min(...path.map((p) => p[1]))];
    }
    const { x, y } = walker(path).at(0.5);
    return [x, y];
}

/** Small tags right above their lines. A tag that would cover another moves below its line or is left out. */
function drawTags({ ctx, place, paint, scale }: Scene, tags: Tag[]): void {
    if (tags.length === 0) return;
    const font = scale.font * 0.9;
    ctx.font = `700 ${font}px ${paint.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const pad = font * 0.45;
    const height = font * 1.5;
    const maxX = place.width ? Math.max(place.x, place.x + place.width * place.scaleX) : Number.POSITIVE_INFINITY;
    const maxY = place.height ? Math.max(place.y, place.y + place.height * place.scaleY) : Number.POSITIVE_INFINITY;
    const taken: Rect[] = [];
    const isFree = (r: Rect) =>
        r.y >= 0 &&
        r.y + r.h <= maxY &&
        !taken.some((o) => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h);
    for (const { text, color, at, gap } of tags.sort((a, b) => b.rank - a.rank)) {
        const w = measureTextWidth(ctx, text) + pad * 2;
        const x = Math.max(0, Math.min(maxX - w, at[0] - w / 2));
        const spot = [at[1] - gap - height, at[1] + gap].map((y) => ({ x, y, w, h: height })).find(isFree);
        if (!spot) continue;
        taken.push(spot);
        roundRectPath(ctx, spot.x, spot.y, spot.w, spot.h, font * 0.25);
        fillPath(ctx, paint.labelBackground);
        strokePath(ctx, color, scale.line * 0.7, 0.95);
        ctx.fillStyle = paint.labelText;
        ctx.fillText(text, spot.x + pad, spot.y + height / 2);
    }
}
