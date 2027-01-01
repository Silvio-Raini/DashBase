// Paints one frame of the video analysis. The player overlay and the export
// share this, so it needs no DOM.

import { circlePath, measureTextWidth, roundRectPath } from "../transcode/canvas-draw.js";
import {
    type AnalysisContext,
    type AnalysisScale,
    drawRoadGeometry,
    type FramePlacement,
    fillPath,
    glowStroke,
    gradient,
    lineFor,
    nearFirst,
    type Point,
    placeBox,
    placePoint,
    type Rect,
    strokePath,
    trace,
} from "./draw-kit.js";
import { drawLaneChangePaths, drawManeuversOnRoad, drawTurnSignals, type ManeuverLabels } from "./draw-maneuvers.js";
import { coveredLanes, drawMarkings, type MarkingLabels } from "./draw-markings.js";
import { type AnalysisColors, type AnalysisSettings, visibleFrame } from "./settings.js";
import {
    type AnalysisFrame,
    type AnalysisPoint,
    type DetectedLane,
    type DetectedObject,
    type LightState,
    VEHICLE_TYPES,
} from "./types.js";

export type { AnalysisContext, AnalysisScale, FramePlacement };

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
    /** Names on the small tags above road users. Without them no tags are drawn. */
    objectTags?: Record<ObjectTag, string>;
    /** Display text for a confidence; `{percent}` stands for the number. */
    percentLabel?: string;
    /** Short names beside turn signals. Without them the lamps carry no label. */
    maneuverLabels?: ManeuverLabels;
    /** Short names beside stop, yield and construction lines. Without them the lines carry no label. */
    markingLabels?: MarkingLabels;
    fontFamily: string;
}

export const OBJECT_TAGS = ["pedestrian", "cyclist", ...VEHICLE_TYPES] as const;
export type ObjectTag = (typeof OBJECT_TAGS)[number];

interface View {
    vanish: Point;
    isUpsideDown: boolean;
    hasVanish: boolean;
}

const CORNERS: readonly Point[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
];
/** Only the largest road users carry a tag, so busy scenes stay readable. */
const MAX_TAGS = 6;
const LAMPS = ["red", "yellow", "green"] as const;

/**
 * Paints the visible part of `frame`. Returns how many objects and lanes were
 * drawn. `covered` names lane lines that markings on another layer replace.
 */
export function drawAnalysisFrame(
    ctx: AnalysisContext,
    source: AnalysisFrame,
    place: FramePlacement,
    paint: AnalysisPaint,
    scale: AnalysisScale,
    covered: readonly string[] = [],
): number {
    const frame = visibleFrame(source, paint.settings);
    const { colors } = paint;
    let drawn = 0;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    if (frame.drivableArea) {
        drawDrivableArea(ctx, frame.drivableArea, place, colors["lane-same"]);
        drawn += 1;
    }
    // Opposite lanes sit on the green road, so they take the oncoming color
    // of their outer line. The own lane stays green on top of that.
    for (const band of oppositeLanes(frame.lanes)) {
        drawLaneSurface(ctx, band, place, colors["lane-opposite"]);
    }
    const own = ownLane(frame.lanes);
    if (own) drawLaneArea(ctx, own, place, colors["lane-same"]);
    // A solid line with a status or a construction line takes the place of the lane line it follows.
    const replaced = new Set([
        ...(frame.solidLines ?? []).map((line) => line.id),
        ...covered,
        ...coveredLanes(frame, paint),
    ]);
    for (const lane of frame.lanes) {
        if (!replaced.has(lane.id)) {
            drawRoadGeometry(ctx, lane, place, colors[`lane-${lane.direction}`], paint.halo, scale.line * 3.2);
        }
        drawn += 1;
    }
    drawn += drawManeuversOnRoad(ctx, frame, place, paint, scale);
    drawn += drawMarkings(ctx, frame, place, paint, scale);

    // Nearer road users stand lower in the frame and cover those behind them.
    const user = (item: DetectedObject, tag: ObjectTag, color: string) => ({
        item,
        tag,
        color,
        rect: placeBox(item.box, place),
    });
    const roadUsers = [
        ...frame.vehicles.map((item) => user(item, item.type, colors[`vehicle-${item.type}`])),
        ...frame.cyclists.map((item) => user(item, "cyclist", colors.cyclists)),
        ...frame.pedestrians.map((item) => user(item, "pedestrian", colors.pedestrians)),
    ].sort((a, b) => a.item.box[1] + a.item.box[3] - (b.item.box[1] + b.item.box[3]));
    const view = viewOf(place, source);
    for (const { rect, color } of roadUsers) {
        const toward = view.hasVanish ? view : { ...view, vanish: [rect.x + rect.w / 2, rect.y - rect.h] as Point };
        drawCuboid(ctx, rect, color, paint.halo, scale.line, toward);
        drawn += 1;
    }
    const { objectTags, percentLabel } = paint;
    if (objectTags && scale.font > 0) {
        const taken: Rect[] = [];
        const largest = roadUsers
            .filter(({ rect }) => Math.max(rect.w, rect.h) >= scale.font * 3.5)
            .sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)
            .slice(0, MAX_TAGS);
        for (const { item, tag, color, rect } of largest) {
            const percent = percentLabel?.replace("{percent}", String(Math.round(item.confidence * 100)));
            drawTag(ctx, rect, percent ? `${objectTags[tag]} ${percent}` : objectTags[tag], color, paint, scale, taken);
        }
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
    drawn += drawLaneChangePaths(ctx, frame, place, paint, scale);
    drawn += drawTurnSignals(ctx, frame, place, paint, scale);
    ctx.restore();
    return drawn;
}

export function signText(label: string, paint: Pick<AnalysisPaint, "signLabels" | "speedLabel">): string {
    if (Object.hasOwn(paint.signLabels, label)) return paint.signLabels[label]!;
    const speed = /^speed_(\d{1,3})$/.exec(label);
    if (speed) return paint.speedLabel.replace("{speed}", speed[1]!);
    return label.replace(/_/g, " ");
}

/**
 * A wireframe cuboid inside the box. The analysis holds no depth, so the far
 * face only recedes toward the vanishing point of the road, which suggests
 * the shape of a vehicle driving along it.
 */
function drawCuboid(ctx: AnalysisContext, rect: Rect, color: string, halo: string, base: number, view: View): void {
    const line = lineFor(rect, base);
    const { near, far } = cuboidFaces(rect, view);
    const up = view.isUpsideDown ? -1 : 1;
    const ground = (r: Rect) => (up > 0 ? r.y + r.h : r.y);
    const roof = (r: Rect) => (up > 0 ? r.y : r.y + r.h);
    const isRight = far.x + far.w > near.x + near.w + 0.5;
    const isLeft = far.x < near.x - 0.5;
    const sideX = (r: Rect) => (isRight ? r.x + r.w : r.x);

    const face = (points: Point[], alpha: number): void => {
        trace(ctx, points);
        ctx.closePath();
        fillPath(ctx, color, alpha);
    };
    if (isRight || isLeft) {
        face(
            [
                [sideX(near), ground(near)],
                [sideX(far), ground(far)],
                [sideX(far), roof(far)],
                [sideX(near), roof(near)],
            ],
            0.22,
        );
    }
    if ((ground(near) - ground(far)) * up > 0.5) {
        face(
            [
                [near.x, ground(near)],
                [near.x + near.w, ground(near)],
                [far.x + far.w, ground(far)],
                [far.x, ground(far)],
            ],
            0.3,
        );
    }

    ctx.beginPath();
    ctx.rect(far.x, far.y, far.w, far.h);
    for (const [kx, ky] of CORNERS) {
        ctx.moveTo(near.x + kx * near.w, near.y + ky * near.h);
        ctx.lineTo(far.x + kx * far.w, far.y + ky * far.h);
    }
    strokePath(ctx, halo, line * 1.4, 0.3);
    strokePath(ctx, color, line * 0.7, 0.7);

    ctx.beginPath();
    ctx.rect(near.x, near.y, near.w, near.h);
    const body = gradient(ctx, [near.x, ground(near)], [near.x, roof(near)], color, [
        [0, 0.4],
        [0.6, 0.12],
        [1, 0.06],
    ]);
    fillPath(ctx, body, body === color ? 0.15 : 1);
    glowStroke(ctx, color, halo, line * 1.15);
}

/**
 * Near and far face of a cuboid. The near face keeps most of `rect`; the far
 * face may reach a little past it, so the cuboid still encloses the object.
 */
function cuboidFaces(rect: Rect, view: View): { near: Rect; far: Rect } {
    const { x, y, w, h } = rect;
    const up = view.isUpsideDown ? -1 : 1;
    const [vx, vy] = view.vanish;
    const ground = up > 0 ? y + h : y;
    // Share of the way to the vanishing point the cuboid reaches.
    const depth = 0.3;
    // Wide boxes show a vehicle from the side, where less depth is visible.
    const reach = Math.min(1, (h / w) * 1.2);
    const limit = w * 0.35;
    const shift = Math.min(limit, Math.max(-limit, (vx - (x + w / 2)) * depth * reach));
    const rise = Math.min(h * 0.25, Math.max(0, (ground - vy) * up * depth));
    const keep = 0.8;
    const inset = Math.max(0, Math.abs(shift) - (w * (1 - keep)) / 2) * 0.7;
    const nearW = w - inset;
    const nearX = shift < 0 ? x + inset : x;
    const farW = nearW * keep;
    const farH = h * keep;
    return {
        near: { x: nearX, y, w: nearW, h },
        far: {
            x: nearX + (nearW - farW) / 2 + shift,
            y: up > 0 ? ground - rise - farH : ground + rise,
            w: farW,
            h: farH,
        },
    };
}

/** Where the road vanishes on the canvas. */
function viewOf(place: FramePlacement, source: AnalysisFrame): View {
    const width = place.width ?? 0;
    const height = place.height ?? 0;
    let at: AnalysisPoint = [width / 2, height / 2];
    const own = ownLane(source.lanes);
    if (own) {
        const [l, r] = own;
        const meet = meeting(l[0]!, l[l.length - 1]!, r[0]!, r[r.length - 1]!);
        if (meet && meet[1] <= Math.max(l[l.length - 1]![1], r[r.length - 1]![1])) at = meet;
    }
    return { vanish: placePoint(at, place), isUpsideDown: place.scaleY < 0, hasVanish: width > 0 || own !== null };
}

function meeting(a: AnalysisPoint, b: AnalysisPoint, c: AnalysisPoint, d: AnalysisPoint): AnalysisPoint | null {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const cross = rx * sy - ry * sx;
    if (Math.abs(cross) < 1e-9) return null;
    const k = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross;
    return [a[0] + rx * k, a[1] + ry * k];
}

/** A small tag on top of a box. Tags that would cover another one are left out. */
function drawTag(
    ctx: AnalysisContext,
    rect: Rect,
    text: string,
    color: string,
    paint: AnalysisPaint,
    scale: AnalysisScale,
    taken: Rect[],
): void {
    const font = scale.font * 0.9;
    ctx.font = `600 ${font}px ${paint.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const pad = font * 0.4;
    const height = font * 1.45;
    const width = measureTextWidth(ctx, text) + pad * 2;
    const above = rect.y - height - scale.line;
    const tag = { x: Math.max(0, rect.x), y: above >= 0 ? above : rect.y + scale.line, w: width, h: height };
    if (taken.some((o) => tag.x < o.x + o.w && o.x < tag.x + tag.w && tag.y < o.y + o.h && o.y < tag.y + tag.h)) {
        return;
    }
    taken.push(tag);
    roundRectPath(ctx, tag.x, tag.y, tag.w, tag.h, font * 0.25);
    fillPath(ctx, paint.labelBackground);
    ctx.beginPath();
    ctx.rect(tag.x, tag.y + tag.h - scale.line, tag.w, scale.line);
    fillPath(ctx, color);
    ctx.fillStyle = paint.labelText;
    ctx.fillText(text, tag.x + pad, tag.y + height / 2);
}

function drawDrivableArea(
    ctx: AnalysisContext,
    area: readonly AnalysisPoint[],
    place: FramePlacement,
    color: string,
): void {
    const points = area.map((point) => placePoint(point, place));
    const ys = points.map((p) => p[1]);
    const low = Math.max(...ys);
    const high = Math.min(...ys);
    const [near, far] = place.scaleY < 0 ? [high, low] : [low, high];
    trace(ctx, points);
    ctx.closePath();
    const fill = gradient(ctx, [0, near], [0, far], color, [
        [0, 0.24],
        [0.7, 0.18],
        [1, 0.06],
    ]);
    fillPath(ctx, fill, fill === color ? 0.2 : 1);
    strokePath(ctx, color, 1, 0.35);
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

/**
 * Each lane marked opposite: its outer line and the inner line toward the
 * own lane. A same-direction neighbor stays without this fill.
 */
function oppositeLanes(lanes: readonly DetectedLane[]): [readonly AnalysisPoint[], readonly AnalysisPoint[]][] {
    const own = ownLane(lanes);
    const lines = lanes.flatMap((lane) => {
        if (lane.shape === "polygon" || lane.points.length < 2) return [];
        return [{ direction: lane.direction, points: nearFirst(lane) }];
    });
    const areas: [readonly AnalysisPoint[], readonly AnalysisPoint[]][] = [];
    for (const line of lines) {
        if (line.direction !== "opposite") continue;
        const outer = line.points;
        const nearX = outer[0]![0];
        let inner: readonly AnalysisPoint[] | null = null;
        if (own) {
            const [left, right] = own;
            if (nearX < left[0]![0]) inner = left;
            else if (nearX > right[0]![0]) inner = right;
        } else {
            for (const other of lines) {
                if (other.direction !== "same") continue;
                const x = other.points[0]![0];
                if (nearX < x && (!inner || x < inner[0]![0])) inner = other.points;
                if (nearX > x && (!inner || x > inner[0]![0])) inner = other.points;
            }
        }
        if (!inner || inner[0]![0] === nearX) continue;
        areas.push(nearX < inner[0]![0] ? [outer, inner] : [inner, outer]);
    }
    return areas;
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

function laneBand(
    [left, right]: [readonly AnalysisPoint[], readonly AnalysisPoint[]],
    place: FramePlacement,
): { a: Point[]; b: Point[] } | null {
    const near = Math.min(left[0]![1], right[0]![1]);
    const far = Math.max(left[left.length - 1]![1], right[right.length - 1]![1]);
    if (near <= far) return null;
    const edge = (points: readonly AnalysisPoint[]): Point[] =>
        Array.from({ length: 9 }, (_, i) => {
            const y = near + ((far - near) * i) / 8;
            return placePoint([xOn(points, y), y], place);
        });
    return { a: edge(left), b: edge(right) };
}

function traceLaneBand(ctx: AnalysisContext, band: { a: Point[]; b: Point[] }): void {
    trace(ctx, [...band.a, ...[...band.b].reverse()]);
    ctx.closePath();
}

/** The road surface of an opposite lane, covering the green drivable fill. */
function drawLaneSurface(
    ctx: AnalysisContext,
    bounds: [readonly AnalysisPoint[], readonly AnalysisPoint[]],
    place: FramePlacement,
    color: string,
): void {
    const band = laneBand(bounds, place);
    if (!band) return;
    traceLaneBand(ctx, band);
    const fill = gradient(ctx, [0, band.a[0]![1]], [0, band.a[8]![1]], color, [
        [0, 0.46],
        [0.7, 0.36],
        [1, 0.16],
    ]);
    fillPath(ctx, fill, fill === color ? 0.32 : 1);
}

function drawLaneArea(
    ctx: AnalysisContext,
    bounds: [readonly AnalysisPoint[], readonly AnalysisPoint[]],
    place: FramePlacement,
    color: string,
): void {
    const band = laneBand(bounds, place);
    if (!band) return;
    traceLaneBand(ctx, band);
    const fill = gradient(ctx, [0, band.a[0]![1]], [0, band.a[8]![1]], color, [
        [0, 0],
        [0.2, 0.26],
        [0.65, 0.12],
        [1, 0],
    ]);
    fillPath(ctx, fill, fill === color ? 0.15 : 1);
}
