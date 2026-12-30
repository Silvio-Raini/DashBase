// Paints one frame of the video analysis. The player overlay and the export
// share this, so it needs no DOM.

import { type AnalysisColors, type AnalysisSettings, visibleFrame } from "./settings.js";
import type { AnalysisBox, AnalysisFrame, DetectedLane, LightState } from "./types.js";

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
    /** Outline that keeps the lines visible on any footage. */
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
    const box = (rect: AnalysisBox, color: string, label?: string, dot?: string): void => {
        drawBox(ctx, rect, place, color, paint, scale, label, dot);
        drawn += 1;
    };
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const lane of frame.lanes) {
        drawLane(ctx, lane, place, colors[`lane-${lane.direction}`], paint.halo, scale.line * 1.5);
        drawn += 1;
    }
    for (const vehicle of frame.vehicles) box(vehicle.box, colors[`vehicle-${vehicle.type}`]);
    for (const item of frame.cyclists) box(item.box, colors.cyclists);
    for (const item of frame.pedestrians) box(item.box, colors.pedestrians);
    for (const sign of frame.trafficSigns) {
        box(sign.box, colors.trafficSigns, sign.label ? signText(sign.label, paint) : undefined);
    }
    for (const light of frame.trafficLights) {
        box(
            light.box,
            colors.trafficLights,
            undefined,
            light.state === "unknown" ? undefined : paint.lightColors[light.state],
        );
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

function drawLane(
    ctx: AnalysisContext,
    lane: DetectedLane,
    place: FramePlacement,
    color: string,
    halo: string,
    width: number,
): void {
    const isPolygon = lane.shape === "polygon";
    ctx.beginPath();
    lane.points.forEach(([x, y], i) => {
        const px = place.x + x * place.scaleX;
        const py = place.y + y * place.scaleY;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    });
    if (isPolygon) {
        ctx.closePath();
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
    }
    ctx.setLineDash(lane.style === "dashed" ? [width * 3, width * 3] : []);
    stroke(ctx, color, halo, width);
    ctx.setLineDash([]);
}

function drawBox(
    ctx: AnalysisContext,
    [x, y, w, h]: AnalysisBox,
    place: FramePlacement,
    color: string,
    paint: AnalysisPaint,
    scale: AnalysisScale,
    label: string | undefined,
    dot: string | undefined,
): void {
    const ax = place.x + x * place.scaleX;
    const ay = place.y + y * place.scaleY;
    const bx = ax + w * place.scaleX;
    const by = ay + h * place.scaleY;
    const left = Math.min(ax, bx);
    const top = Math.min(ay, by);
    ctx.beginPath();
    ctx.rect(left, top, Math.abs(bx - ax), Math.abs(by - ay));
    stroke(ctx, color, paint.halo, scale.line);
    if (dot) {
        const radius = Math.max(scale.line * 2.5, scale.font * 0.4);
        const cx = Math.max(ax, bx) + radius + scale.line * 1.5;
        const cy = top + radius;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = dot;
        ctx.fill();
        ctx.lineWidth = scale.line;
        ctx.strokeStyle = paint.labelBackground;
        ctx.stroke();
    }
    if (label && scale.font > 0) {
        ctx.font = `600 ${scale.font}px ${paint.fontFamily}`;
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        const pad = scale.font * 0.3;
        const height = scale.font + pad * 1.5;
        const above = top - height - scale.line;
        const labelTop = above >= 0 ? above : Math.max(ay, by) + scale.line;
        ctx.fillStyle = paint.labelBackground;
        ctx.fillRect(left - scale.line / 2, labelTop, ctx.measureText(label).width + pad * 2, height);
        ctx.fillStyle = paint.labelText;
        ctx.fillText(label, left - scale.line / 2 + pad, labelTop + height / 2);
    }
}

function stroke(ctx: AnalysisContext, color: string, halo: string, width: number): void {
    ctx.lineWidth = width * 2;
    ctx.strokeStyle = halo;
    ctx.stroke();
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
}
