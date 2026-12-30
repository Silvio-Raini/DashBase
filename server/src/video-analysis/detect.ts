import { iouOf } from "../plates/geometry.js";
import { overlapArea, type Rect, unionOf } from "./image.js";

// Fixed by scripts/export-road-user-model.py.
export const ROAD_INPUT = { width: 640, height: 384 } as const;
export const ROAD_CLASSES = ["car", "motorcycle", "bus", "truck", "person", "bicycle", "light", "stop"] as const;
export type RoadClass = (typeof ROAD_CLASSES)[number];
const ROW = 4 + ROAD_CLASSES.length;

// Fixed by the sign detector; see server/models/analysis/NOTICE.
export const SIGN_INPUT = { width: 640, height: 640 } as const;

export type SceneKind = RoadClass | "cyclist" | "sign";

export interface Detection<K extends string = SceneKind> extends Rect {
    kind: K;
    score: number;
}

const MIN_SCORE = 0.3;
/** Bicycles and riders are often half hidden; pairing them confirms a weaker box. */
const MIN_PAIR_SCORE = 0.2;
const MAX_OVERLAP = 0.5;
const MAX_BOXES = 40;
const MIN_SIGN_SCORE = 0.4;
const MIN_LIGHT_SCORE = 0.4;
/** Wider and flatter boxes at the lower edge are the bonnet or the dashboard. */
const BONNET_WIDTH = 0.6;
const BONNET_SHAPE = 0.45;

const groupOf = (kind: RoadClass): string => (kind === "car" || kind === "bus" || kind === "truck" ? "vehicle" : kind);

/** Turns model rows (x1, y1, x2, y2, one score per class) into boxes of a `width` by `height` frame. */
export function decodeRoadUsers(data: ArrayLike<number>, width: number, height: number): Detection<RoadClass>[] {
    const sx = width / ROAD_INPUT.width;
    const sy = height / ROAD_INPUT.height;
    const found: Detection<RoadClass>[] = [];
    for (let row = 0; row + ROW <= data.length; row += ROW) {
        let best = 0;
        for (let k = 1; k < ROAD_CLASSES.length; k += 1) if (data[row + 4 + k]! > data[row + 4 + best]!) best = k;
        const score = data[row + 4 + best]!;
        const kind = ROAD_CLASSES[best]!;
        const isPairable = kind === "person" || kind === "bicycle" || kind === "motorcycle";
        if (!(score >= (isPairable ? MIN_PAIR_SCORE : MIN_SCORE))) continue;
        const box = clipped(
            data[row]! * sx,
            data[row + 1]! * sy,
            data[row + 2]! * sx,
            data[row + 3]! * sy,
            width,
            height,
        );
        if (box) found.push({ ...box, kind, score });
    }
    return strongest(found, (a, b) => groupOf(a.kind) === groupOf(b.kind) && iouOf(a, b) > MAX_OVERLAP);
}

/** Turns the sign detector's output (center and size in shares of the frame) into boxes. */
export function decodeSigns(
    scores: ArrayLike<number>,
    boxes: ArrayLike<number>,
    width: number,
    height: number,
): Detection<"sign" | "light">[] {
    const found: Detection<"sign" | "light">[] = [];
    for (let i = 0; i * 2 + 1 < scores.length; i += 1) {
        const isSign = scores[i * 2]! >= scores[i * 2 + 1]!;
        const score = scores[i * 2 + (isSign ? 0 : 1)]!;
        if (!(score >= (isSign ? MIN_SIGN_SCORE : MIN_LIGHT_SCORE))) continue;
        const cx = boxes[i * 4]! * width;
        const cy = boxes[i * 4 + 1]! * height;
        const w = boxes[i * 4 + 2]! * width;
        const h = boxes[i * 4 + 3]! * height;
        const box = clipped(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, width, height);
        if (box) found.push({ ...box, kind: isSign ? "sign" : "light", score });
    }
    return strongest(found, (a, b) => a.kind === b.kind && iouOf(a, b) > MAX_OVERLAP);
}

/**
 * Sorts the detections of one frame. A person on a bicycle becomes one
 * cyclist, a person on a motorcycle part of that motorcycle. Bicycles
 * without a rider are left out.
 */
export function sortScene(found: readonly Detection<RoadClass>[], width: number, height: number): Detection[] {
    const out: Detection[] = [];
    const people = found.filter((d) => d.kind === "person");
    const riders = new Set<Detection<RoadClass>>();
    const wheels = found
        .filter((d) => d.kind === "bicycle" || d.kind === "motorcycle")
        .sort((a, b) => b.score - a.score);
    for (const wheel of wheels) {
        let rider: Detection<RoadClass> | null = null;
        let best = 0;
        for (const person of people) {
            if (riders.has(person)) continue;
            const fit = riderFit(person, wheel);
            if (fit > best) {
                best = fit;
                rider = person;
            }
        }
        if (rider) riders.add(rider);
        if (wheel.kind === "bicycle") {
            if (rider && Math.max(rider.score, wheel.score) >= MIN_SCORE) {
                out.push({ ...unionOf(rider, wheel), kind: "cyclist", score: (rider.score + wheel.score) / 2 });
            }
        } else if (rider) {
            out.push({ ...unionOf(rider, wheel), kind: "motorcycle", score: Math.max(rider.score, wheel.score) });
        } else if (wheel.score >= MIN_SCORE) out.push(wheel);
    }
    const vehicles = found.filter((d) => groupOf(d.kind) === "vehicle" && !isBonnet(d, width, height));
    out.push(...vehicles);
    for (const person of people) {
        if (riders.has(person) || person.score < MIN_SCORE) continue;
        // Someone seen through a window sits inside the vehicle.
        if (vehicles.some((v) => isInside(person, v))) continue;
        out.push(person);
    }
    for (const d of found) if (d.kind === "light" || d.kind === "stop") out.push(d);
    return out;
}

/** How well a person sits on a two-wheeler; 0 when not at all. */
function riderFit(person: Rect, wheel: Rect): number {
    const shared = Math.min(person.x + person.w, wheel.x + wheel.w) - Math.max(person.x, wheel.x);
    const across = shared / Math.min(person.w, wheel.w);
    if (across < 0.5) return 0;
    const center = person.x + person.w / 2;
    if (center < wheel.x - wheel.w * 0.15 || center > wheel.x + wheel.w * 1.15) return 0;
    const feet = person.y + person.h;
    const isAbove = person.y < wheel.y + wheel.h * 0.1;
    const isOn = feet > wheel.y + wheel.h * 0.2 && feet < wheel.y + wheel.h * 1.2;
    const isSized = person.h > wheel.h * 0.5 && person.h < wheel.h * 3;
    return isAbove && isOn && isSized ? across : 0;
}

function isInside(person: Rect, vehicle: Rect): boolean {
    return (
        overlapArea(person, vehicle) > 0.9 * person.w * person.h && person.y + person.h < vehicle.y + vehicle.h * 0.75
    );
}

function isBonnet(box: Rect, width: number, height: number): boolean {
    return box.w > width * BONNET_WIDTH && box.h / box.w < BONNET_SHAPE && box.y + box.h > height * 0.9;
}

function strongest<T extends Detection>(found: T[], isSame: (a: T, b: T) => boolean): T[] {
    const kept: T[] = [];
    for (const box of found.sort((a, b) => b.score - a.score)) {
        if (kept.length >= MAX_BOXES) break;
        if (!kept.some((other) => isSame(other, box))) kept.push(box);
    }
    return kept;
}

function clipped(x1: number, y1: number, x2: number, y2: number, width: number, height: number): Rect | null {
    const left = Math.max(0, x1);
    const top = Math.max(0, y1);
    const right = Math.min(width, x2);
    const bottom = Math.min(height, y2);
    if (!(right - left >= 2) || !(bottom - top >= 2)) return null;
    return { x: left, y: top, w: right - left, h: bottom - top };
}
