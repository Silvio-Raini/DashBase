// Finds temporary yellow or orange lines through roadworks and notes where an
// old white marking still runs beside them.

import type { RgbImage } from "./image.js";
import type { RoadMasks } from "./lanes.js";
import type { AnalysisPoint } from "./types.js";

/** A construction line in one frame, in pixels of that frame. */
export interface ConstructionSighting {
    points: AnalysisPoint[];
    confidence: number;
    hasConflictWithLegacyMarking: boolean;
    conflictZone?: AnalysisPoint[];
}

interface Sample {
    x: number;
    y: number;
    white: boolean;
}

/**
 * Collects yellow and orange paint on the road and joins it into lines that
 * run away from the camera. A white marking close beside such a line counts
 * as a conflict with the old layout.
 */
export function findConstructionLines(
    image: RgbImage,
    masks: RoadMasks,
    horizon: number | null,
): ConstructionSighting[] {
    const samples = yellowSamples(image, masks, horizon);
    if (samples.length < 12) return [];
    const tracks = cluster(samples, image.width);
    const out: ConstructionSighting[] = [];
    for (const track of tracks) {
        if (track.length < 8) continue;
        track.sort((a, b) => b.y - a.y);
        const span = track[0]!.y - track[track.length - 1]!.y;
        if (span < image.height * 0.08) continue;
        const xs = track.map((s) => s.x);
        // A blob, such as a shelter roof, spreads sideways. A line stays narrow.
        if (Math.max(...xs) - Math.min(...xs) > span * 1.8 + image.width * 0.08) continue;
        const points = thin(track).map((s) => [s.x, s.y] as AnalysisPoint);
        if (points.length < 2) continue;
        const conflict = track.filter((s) => s.white).length >= track.length * 0.35;
        const sighting: ConstructionSighting = {
            points,
            confidence: Math.round(Math.min(0.95, 0.5 + track.length / 80) * 100) / 100,
            hasConflictWithLegacyMarking: conflict,
        };
        if (conflict) sighting.conflictZone = zoneOf(points, image.width);
        out.push(sighting);
    }
    return out.slice(0, 4);
}

function yellowSamples(image: RgbImage, masks: RoadMasks, horizon: number | null): Sample[] {
    const { width, height, data } = image;
    const top = Math.round(Math.max(0.42, (horizon ?? 0.45) + 0.02) * height);
    const out: Sample[] = [];
    for (let y = top; y < height - 4; y += 2) {
        for (let x = 4; x < width - 4; x += 2) {
            const i = (y * width + x) * 3;
            const r = data[i]!;
            const g = data[i + 1]!;
            const b = data[i + 2]!;
            if (!isYellow(r, g, b)) continue;
            if (!insideRoad(masks, x, y, width, height)) continue;
            // Paint, not a large yellow surface: neighbors across the line are darker or grayer.
            const side = Math.max(3, Math.round(width * 0.006));
            if (isYellow(...rgb(data, width, x - side, y)) && isYellow(...rgb(data, width, x + side, y))) continue;
            out.push({ x, y, white: nearbyWhite(data, width, height, x, y) });
        }
    }
    return out;
}

function isYellow(r: number, g: number, b: number): boolean {
    // Yellow or orange paint. Green-yellow leaves fail because red stays ahead of green.
    return r > 150 && g > 90 && g < r + 8 && b < 100 && r - b > 70 && g - b > 30;
}

function rgb(data: Uint8Array, width: number, x: number, y: number): [number, number, number] {
    const xx = Math.max(0, Math.min(width - 1, x));
    const i = (y * width + xx) * 3;
    return [data[i]!, data[i + 1]!, data[i + 2]!];
}

/** On the road and not on its outer edge, where verges and signs sit. */
function insideRoad(masks: RoadMasks, x: number, y: number, width: number, height: number): boolean {
    const col = Math.min(masks.width - 1, Math.floor((x * masks.width) / width));
    const row = Math.min(masks.height - 1, Math.floor((y * masks.height) / height));
    if (masks.drivable[row * masks.width + col]! <= 0.55) return false;
    const left = masks.drivable[row * masks.width + Math.max(0, col - 4)]! > 0.4;
    const right = masks.drivable[row * masks.width + Math.min(masks.width - 1, col + 4)]! > 0.4;
    return left && right;
}

function nearbyWhite(data: Uint8Array, width: number, height: number, x: number, y: number): boolean {
    const reach = Math.max(8, Math.round(width * 0.02));
    for (const dx of [-reach, reach]) {
        const xx = x + dx;
        if (xx < 0 || xx >= width) continue;
        const i = (y * width + xx) * 3;
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (luma > 150 && sat < 45) return true;
    }
    void height;
    return false;
}

function cluster(samples: readonly Sample[], width: number): Sample[][] {
    const tracks: Sample[][] = [];
    for (const sample of samples) {
        const track = tracks.find((group) => {
            const last = group[group.length - 1]!;
            return Math.abs(sample.y - last.y) <= 4 && Math.abs(sample.x - last.x) < width * 0.04;
        });
        if (track) track.push(sample);
        else tracks.push([sample]);
    }
    return tracks;
}

function thin(track: readonly Sample[]): Sample[] {
    const out: Sample[] = [];
    for (const sample of track) {
        const prev = out[out.length - 1];
        if (!prev || prev.y - sample.y >= 12) out.push(sample);
    }
    if (out[out.length - 1] !== track[track.length - 1]) out.push(track[track.length - 1]!);
    return out;
}

function zoneOf(points: readonly AnalysisPoint[], width: number): AnalysisPoint[] {
    const pad = Math.max(8, width * 0.015);
    const left = points.map(([x, y]) => [x - pad, y] as AnalysisPoint);
    const right = [...points].reverse().map(([x, y]) => [x + pad, y] as AnalysisPoint);
    return [...left, ...right];
}
