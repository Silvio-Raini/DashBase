import { trackDistanceM } from "../gps-text.js";
import type { GpsPoint } from "../store/types.js";

export interface OverlayReading {
    t: number;
    lat: number;
    lon: number;
    shape: string;
    stepDeg: number;
    speedMps: number | null;
}

/** Fewer agreeing readings than this could be chance. */
export const MIN_READINGS = 3;
/** Share of the samples between the first and last reading that must agree. */
const MIN_COVERAGE = 0.5;
/** Share of all readings that must agree with each other. */
const MIN_AGREEMENT = 0.7;
/** 360 km/h; anything faster between two positions is a misread. */
const MAX_SPEED_MPS = 100;
/** Some cameras refresh the printed position only every few seconds. */
const MAX_HOLD_SEC = 10;
const JITTER_M = 40;
const M_PER_DEG = 111_320;
/** How far back the route search looks for a predecessor. */
const LOOKBACK = 60;

function distanceM(a: OverlayReading, b: OverlayReading): number {
    return trackDistanceM([a, b]);
}

function slackM(reading: OverlayReading): number {
    return JITTER_M + 2 * reading.stepDeg * M_PER_DEG;
}

function isSamePlace(a: OverlayReading, b: OverlayReading): boolean {
    return a.lat === b.lat && a.lon === b.lon;
}

/**
 * Keeps the readings that form one plausible route. Returns nothing when too
 * few agree. Gaps stay gaps: no position is filled in.
 */
export function trackFromReadings(readings: readonly OverlayReading[], sampleTimes: readonly number[]): GpsPoint[] {
    const sorted = readings.slice().sort((a, b) => a.t - b.t);
    const shape = commonShape(sorted);
    if (!shape) return [];
    const kept = withoutSpikes(longestRoute(sorted.filter((reading) => reading.shape === shape)));
    if (kept.length < MIN_READINGS || kept.length < sorted.length * MIN_AGREEMENT) return [];
    const first = kept[0]!.t;
    const last = kept[kept.length - 1]!.t;
    const sampled = sampleTimes.filter((t) => t >= first && t <= last).length;
    if (kept.length < sampled * MIN_COVERAGE) return [];
    if (hasTrustedSpeed(kept)) {
        return kept.map(({ lat, lon, t, speedMps }) => ({
            lat,
            lon,
            t,
            speedMps: Math.round(speedMps! * 100) / 100,
        }));
    }
    return withoutHeldRepeats(kept).map(({ lat, lon, t }) => ({ lat, lon, t }));
}

function commonShape(readings: readonly OverlayReading[]): string | null {
    const counts = new Map<string, number>();
    for (const reading of readings) counts.set(reading.shape, (counts.get(reading.shape) ?? 0) + 1);
    let best: string | null = null;
    for (const [shape, count] of counts) if (!best || count > counts.get(best)!) best = shape;
    return best;
}

/** The longest chain of readings a vehicle could have driven through. */
function longestRoute(readings: readonly OverlayReading[]): OverlayReading[] {
    const length = readings.map(() => 1);
    const before = readings.map(() => -1);
    const since = readings.map((reading) => reading.t);
    let end = -1;
    for (let i = 0; i < readings.length; i += 1) {
        const b = readings[i]!;
        for (let j = Math.max(0, i - LOOKBACK); j < i; j += 1) {
            if (length[j]! + 1 <= length[i]!) continue;
            const a = readings[j]!;
            const held = Math.min(MAX_HOLD_SEC, a.t - since[j]!);
            // The first position of a recording may already be old.
            const unknownHold = since[j] === readings[0]!.t ? MAX_HOLD_SEC - held : 0;
            const elapsed = b.t - a.t + held + unknownHold;
            if (distanceM(a, b) > slackM(a) + MAX_SPEED_MPS * elapsed) continue;
            length[i] = length[j]! + 1;
            before[i] = j;
            since[i] = isSamePlace(a, b) ? since[j]! : b.t;
        }
        if (end < 0 || length[i]! > length[end]!) end = i;
    }
    const route: OverlayReading[] = [];
    for (let i = end; i >= 0; i = before[i]!) route.push(readings[i]!);
    return route.reverse();
}

/** Consecutive readings of one position. */
function runsOf(route: readonly OverlayReading[]): OverlayReading[][] {
    const runs: OverlayReading[][] = [];
    for (const reading of route) {
        const run = runs.at(-1);
        if (run && isSamePlace(run[0]!, reading)) run.push(reading);
        else runs.push([reading]);
    }
    return runs;
}

/** Drops a position that leaves the route and returns at once. */
function withoutSpikes(route: readonly OverlayReading[]): OverlayReading[] {
    const runs = runsOf(route);
    return runs
        .filter((run, i) => {
            const a = runs[i - 1]?.[0];
            const b = runs[i + 1]?.[0];
            if (!a || !b) return true;
            const here = run[0]!;
            if (run.at(-1)!.t - here.t > MAX_HOLD_SEC) return true;
            const direct = distanceM(a, b);
            const detour = distanceM(a, here) + distanceM(here, b) - direct;
            return detour <= Math.max(2 * slackM(here), direct);
        })
        .flat();
}

/**
 * Without a printed speed the client derives it from neighboring points. An
 * overlay that holds each position for seconds would give a sawtooth, so
 * such an overlay keeps only the first reading of each position.
 */
function withoutHeldRepeats(route: readonly OverlayReading[]): OverlayReading[] {
    const runs = runsOf(route);
    const inner = runs.slice(1, -1);
    if (inner.length < 2) return [...route];
    const holds = inner.map((run) => run.length).sort((a, b) => a - b);
    const periods = inner.map((run, i) => runs[i + 2]![0]!.t - run[0]!.t).sort((a, b) => a - b);
    const period = periods[Math.floor(periods.length / 2)]!;
    if (holds[Math.floor(holds.length / 2)]! < 2 || period > MAX_HOLD_SEC) return [...route];
    const kept: OverlayReading[] = [];
    for (const [i, run] of runs.entries()) {
        const next = runs[i + 1]?.[0];
        // A longer hold is a stop and keeps its readings.
        if (next && next.t - run[0]!.t <= Math.min(MAX_HOLD_SEC, period * 1.5)) kept.push(run[0]!);
        else kept.push(...run);
    }
    return kept;
}

/**
 * The client estimates speed only for a track without any, so the printed
 * speed is kept for every point or for none. It must match the distance driven.
 */
function hasTrustedSpeed(route: readonly OverlayReading[]): boolean {
    if (route.some((reading) => reading.speedMps === null)) return false;
    let printed = 0;
    for (let i = 1; i < route.length; i += 1) {
        const a = route[i - 1]!;
        const b = route[i]!;
        printed += ((a.speedMps! + b.speedMps!) / 2) * (b.t - a.t);
    }
    let driven = 0;
    let anchor = route[0]!;
    for (const [i, reading] of route.entries()) {
        // Rounding of the printed digits would add up over short steps.
        const step = distanceM(anchor, reading);
        if (step > slackM(reading) || i === route.length - 1) {
            driven += step;
            anchor = reading;
        }
    }
    const fastest = Math.max(...route.map((reading) => reading.speedMps!));
    // A held position can hide or add one refresh period of travel.
    const tolerance = Math.max(3 * slackM(anchor), fastest * MAX_HOLD_SEC * 0.6, 0.35 * Math.max(driven, printed));
    return Math.abs(driven - printed) <= tolerance;
}
