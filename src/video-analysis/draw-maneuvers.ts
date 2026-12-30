// Paints solid lines, turn signals and expected lane changes. `draw.ts` calls
// this with the part of a frame the settings let through.

import { circlePath, measureTextWidth, roundRectPath } from "../transcode/canvas-draw.js";
import type { AnalysisPaint } from "./draw.js";
import {
    type AnalysisContext,
    type AnalysisScale,
    drawRoadGeometry,
    type FramePlacement,
    fillPath,
    glowStroke,
    gradient,
    placeBox,
    placePoint,
    type Rect,
    strokePath,
    trace,
    walker,
} from "./draw-kit.js";
import type { AnalysisFrame, LaneChange, SignalDirection, SolidLine, TurnSignal } from "./types.js";

export type ManeuverLabels = Record<SignalDirection, string>;

/** Flashes per second of the drawn lamp. The pulse follows the playback time, so scrubbing stays steady. */
const PULSE_HZ = 1.5;
const PATH_DOTS = 9;
const HATCHES = 7;

/** What lies on the road, below the vehicles. Returns how many solid lines were drawn. */
export function drawManeuversOnRoad(
    ctx: AnalysisContext,
    frame: AnalysisFrame,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): number {
    let drawn = 0;
    if (paint.settings.showSolidLineAlerts) {
        for (const line of frame.solidLines ?? []) {
            drawSolidLine(ctx, line, place, paint, scale);
            drawn += 1;
        }
    }
    for (const change of shownChanges(frame, paint)) drawTargetZone(ctx, change, place, paint, scale);
    return drawn;
}

/**
 * The arrows into the target lanes, above the vehicles so that traffic does
 * not hide them. Returns how many were drawn.
 */
export function drawLaneChangePaths(
    ctx: AnalysisContext,
    frame: AnalysisFrame,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): number {
    const changes = shownChanges(frame, paint);
    for (const change of changes) drawPath(ctx, change, frame.t, place, paint, scale);
    return changes.length;
}

function shownChanges(frame: AnalysisFrame, paint: AnalysisPaint): LaneChange[] {
    if (!paint.settings.showLaneChangePaths) return [];
    return (frame.turnSignals ?? []).flatMap((signal) =>
        signal.isActive && signal.laneChange && signal.laneChange.pathPoints.length >= 2 ? [signal.laneChange] : [],
    );
}

/** The lamps on the vehicles, above their boxes. Returns how many were drawn. */
export function drawTurnSignals(
    ctx: AnalysisContext,
    frame: AnalysisFrame,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): number {
    if (!paint.settings.showTurnSignals) return 0;
    const signals = (frame.turnSignals ?? []).filter((signal) => signal.isActive);
    const pulse = 0.5 + 0.5 * Math.cos(frame.t * PULSE_HZ * 2 * Math.PI);
    const labeled = new Set<string>();
    for (const signal of signals) {
        const vehicle = placeBox(signal.vehicleBox, place);
        const lamp = grown(placeBox(signal.blinkerBox, place), scale.line * 7);
        drawLamp(ctx, lamp, pulse, paint, scale);
        const direction = shownDirection(signal.direction, place);
        const text = paint.maneuverLabels?.[direction];
        const key = `${signal.vehicleId}:${direction}`;
        if (text && scale.font > 0 && !labeled.has(key)) {
            labeled.add(key);
            drawSignalLabel(ctx, text, direction, lamp, vehicle, limitsOf(place), paint, scale);
        }
    }
    return signals.length;
}

/** Directions name a side of the picture, so a mirrored view swaps them. */
function shownDirection(direction: TurnSignal["direction"], place: FramePlacement): SignalDirection {
    if (place.scaleX >= 0 || direction === "hazard") return direction;
    return direction === "left" ? "right" : "left";
}

function drawSolidLine(
    ctx: AnalysisContext,
    line: SolidLine,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): void {
    // The ban and its violation share a color; a violation is drawn heavier.
    const color = line.status === "warning" ? paint.colors.solidLineWarning : paint.colors.solidLines;
    const isViolation = line.status === "violation";
    const isAlert = line.status !== "normal";
    drawRoadGeometry(ctx, line, place, color, paint.halo, scale.line * (isViolation ? 5.4 : isAlert ? 4.6 : 4));
    if (isAlert) {
        // Alerts keep their full strength up to the far end.
        trace(
            ctx,
            line.points.map((point) => placePoint(point, place)),
        );
        glowStroke(ctx, color, paint.halo, scale.line * (isViolation ? 1.8 : 1.2));
    }
    if (line.crossingBox) drawHatching(ctx, placeBox(line.crossingBox, place), color, paint.halo, scale.line);
}

/** A translucent patch with diagonal stripes, like a hatched area on the road. */
function drawHatching(ctx: AnalysisContext, rect: Rect, color: string, halo: string, line: number): void {
    const { x, y, w, h } = rect;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    fillPath(ctx, color, 0.25);
    const step = (w + h) / HATCHES;
    ctx.beginPath();
    for (let i = 1; i < HATCHES; i += 1) {
        // Each stripe runs along u - v = c inside the patch.
        const c = i * step - h;
        const from = Math.max(0, -c);
        const to = Math.min(h, w - c);
        if (to <= from) continue;
        ctx.moveTo(x + c + from, y + h - from);
        ctx.lineTo(x + c + to, y + h - to);
    }
    strokePath(ctx, color, Math.max(line, step * 0.3), 0.7);
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    glowStroke(ctx, color, halo, line);
}

function drawTargetZone(
    ctx: AnalysisContext,
    change: LaneChange,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): void {
    if (change.targetZone.length < 3) return;
    const color = paint.colors.laneChanges;
    const start = placePoint(change.pathPoints[0]!, place);
    const end = placePoint(change.pathPoints[change.pathPoints.length - 1]!, place);
    trace(
        ctx,
        change.targetZone.map((point) => placePoint(point, place)),
    );
    ctx.closePath();
    const fill = gradient(ctx, start, end, color, [
        [0, 0.4],
        [1, 0.2],
    ]);
    fillPath(ctx, fill, fill === color ? 0.3 : 1);
    ctx.setLineDash([scale.line * 3, scale.line * 2.5]);
    strokePath(ctx, paint.halo, scale.line * 1.6, 0.4);
    strokePath(ctx, color, scale.line, 0.95);
    ctx.setLineDash([]);
}

function drawPath(
    ctx: AnalysisContext,
    change: LaneChange,
    t: number,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): void {
    const color = paint.colors.laneChanges;
    const path = change.pathPoints.map((point) => placePoint(point, place));
    const end = path[path.length - 1]!;

    const along = walker(path);
    if (along.length <= 0) return;
    const head = Math.min(along.length * 0.35, scale.line * 7);
    const reach = 1 - (head * 0.8) / along.length;
    trace(ctx, path);
    strokePath(ctx, color, scale.line * 4, 0.18);
    // Dots travel toward the target.
    const shift = (t * 1.2) % 1;
    for (let i = 0; i < PATH_DOTS; i += 1) {
        const share = ((i + shift) / PATH_DOTS) * reach;
        const { x, y } = along.at(share);
        const radius = scale.line * (1.9 - 0.8 * share);
        circlePath(ctx, x, y, radius * 1.45);
        fillPath(ctx, paint.halo, 0.6);
        circlePath(ctx, x, y, radius);
        fillPath(ctx, color);
    }
    const back = along.at(reach);
    const length = Math.hypot(end[0] - back.x, end[1] - back.y) || 1;
    const ux = (end[0] - back.x) / length;
    const uy = (end[1] - back.y) / length;
    const bx = end[0] - ux * head;
    const by = end[1] - uy * head;
    const half = head * 0.6;
    trace(ctx, [
        end,
        [bx - uy * half, by + ux * half],
        [bx + ux * head * 0.25, by + uy * head * 0.25],
        [bx + uy * half, by - ux * half],
    ]);
    ctx.closePath();
    strokePath(ctx, paint.halo, scale.line * 1.5, 0.6);
    fillPath(ctx, color);
}

function grown(rect: Rect, min: number): Rect {
    const w = Math.max(rect.w, min);
    const h = Math.max(rect.h, min * 0.8);
    return { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h };
}

/** Corner brackets locked onto the lamp, with a pulsing glow inside. */
function drawLamp(ctx: AnalysisContext, rect: Rect, pulse: number, paint: AnalysisPaint, scale: AnalysisScale): void {
    const color = paint.colors.turnSignals;
    const { x, y, w, h } = rect;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    fillPath(ctx, color, 0.12 + 0.3 * pulse);
    strokePath(ctx, color, scale.line * 0.6, 0.6);
    const arm = Math.min(w, h) * 0.38;
    const corners: [number, number, number, number][] = [
        [x, y, 1, 1],
        [x + w, y, -1, 1],
        [x + w, y + h, -1, -1],
        [x, y + h, 1, -1],
    ];
    ctx.beginPath();
    for (const [cx, cy, sx, sy] of corners) {
        ctx.moveTo(cx + sx * arm, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + sy * arm);
    }
    strokePath(ctx, paint.halo, scale.line * 2.4, 0.8);
    strokePath(ctx, color, scale.line * 3.2, 0.15 + 0.2 * pulse);
    strokePath(ctx, color, scale.line * 1.4);
}

function limitsOf(place: FramePlacement): [number, number] {
    return [
        place.width ? Math.max(place.x, place.x + place.width * place.scaleX) : Number.POSITIVE_INFINITY,
        place.height ? Math.max(place.y, place.y + place.height * place.scaleY) : Number.POSITIVE_INFINITY,
    ];
}

/** A small tag below the vehicle on the side of the lamp, clear of the path that leads away from it. */
function drawSignalLabel(
    ctx: AnalysisContext,
    text: string,
    direction: SignalDirection,
    lamp: Rect,
    vehicle: Rect,
    [maxX, maxY]: [number, number],
    paint: AnalysisPaint,
    scale: AnalysisScale,
): void {
    const font = scale.font * 0.9;
    ctx.font = `700 ${font}px ${paint.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const pad = font * 0.45;
    const height = font * 1.5;
    const width = measureTextWidth(ctx, text) + pad * 2;
    const gap = scale.line * 3;
    const isLeft = direction === "left" || (direction === "hazard" && lamp.x + lamp.w / 2 < vehicle.x + vehicle.w / 2);
    const wanted =
        direction === "hazard"
            ? vehicle.x + (vehicle.w - width) / 2
            : isLeft
              ? vehicle.x
              : vehicle.x + vehicle.w - width;
    const left = Math.max(0, Math.min(maxX - width, wanted));
    const below = Math.max(lamp.y + lamp.h, vehicle.y + vehicle.h) + gap;
    const top = Math.max(0, below + height <= maxY ? below : vehicle.y + vehicle.h - gap - height);
    roundRectPath(ctx, left, top, width, height, font * 0.25);
    fillPath(ctx, paint.labelBackground);
    strokePath(ctx, paint.colors.turnSignals, scale.line * 0.7, 0.95);
    ctx.fillStyle = paint.labelText;
    ctx.fillText(text, left + pad, top + height / 2);
}
