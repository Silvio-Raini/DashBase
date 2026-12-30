// Finds periodically blinking lamps in a dense series of crops of one vehicle.

import type { Rect } from "./image.js";
import type { SignalDirection } from "./types.js";

/** Cells of the grid each crop is reduced to. */
export const GRID_W = 32;
export const GRID_H = 24;
const CELLS = GRID_W * GRID_H;

/** Regulations allow 60 to 120 flashes a minute; a little slack covers measuring errors. */
const MIN_HZ = 0.95;
const MAX_HZ = 2.1;
const HZ_STEP = 0.1;
const WINDOW_SEC = 3;
/** Shortest stretch in which three flashes of a slow signal fit. */
export const MIN_WATCH_SEC = 2.2;
const HOP_SEC = 0.5;
/** Rows of the crop in which lamps sit. Lower down, road markings pass through the corners of the box. */
const TOP_ROW = 5;
const BOTTOM_ROW = 20;
/** Smallest amplitude of the rhythm in the blurred lamp measure. */
const MIN_AMP = 14;
/** Share of a cell's variation that one rhythm explains. */
const MIN_RHYTHM = 0.5;
const MIN_FLASHES = 3;
/** Smallest swing of the lamp measure between lit and dark. */
const MIN_SWING = 24;
/** Share of the lamp's variation over all its flashes that the rhythm explains. */
const MIN_STEADINESS = 0.6;
const MIN_QUALITY = 0.55;
/** Largest share of the crop a lamp covers. */
const MAX_LAMP_SHARE = 0.1;
/** Lamps sit in the outer parts of the vehicle. */
const SIDE_REACH = 0.4;
/** Least distance between the two lamps of hazard lights, in shares of the crop. */
const MIN_PAIR_GAP = 0.35;
/** Least likeness of the vehicle to itself half a second later; below it the track lost the vehicle. */
const MIN_LIKENESS = 0.6;
const MAX_SEEDS = 4;

export interface BlinkEpisode {
    /** Seconds in the recording. */
    start: number;
    end: number;
    direction: SignalDirection;
    /** Lamps in shares of the crop; two for hazard lights. */
    lamps: Rect[];
    confidence: number;
}

interface Seed {
    from: number;
    to: number;
    cells: number[];
    hz: number;
    score: number;
}

interface Lamp {
    start: number;
    end: number;
    cells: number[];
    hz: number;
    swing: number;
    quality: number;
    /** The lamp's measure less its slow changes, over the whole series. */
    wave: Float32Array;
}

/**
 * `crops` holds GRID_W by GRID_H RGB cells per sample, `1 / fps` seconds
 * apart from `t0`.
 */
export function findBlinks(crops: readonly Uint8Array[], t0: number, fps: number): BlinkEpisode[] {
    const n = crops.length;
    if (n < MIN_WATCH_SEC * fps) return [];
    const likeness = likenessOf(crops, fps);
    const isHeld = (from: number, to: number) => percentile(likeness.subarray(from, to), 0.5) >= MIN_LIKENESS;
    if (percentile(likeness, 0.9) < MIN_LIKENESS) return [];
    const measure = lampMeasure(crops);
    const length = Math.min(n, Math.round(WINDOW_SEC * fps));
    const hop = Math.max(1, Math.round(HOP_SEC * fps));
    const basis = basisOf(length, fps);

    const seeds: Seed[] = [];
    for (let from = 0; ; from += hop) {
        const at = Math.min(from, n - length);
        if (isHeld(at, at + length)) seeds.push(...seedsIn(measure, at, length, basis));
        if (at === n - length) break;
    }
    const lamps: Lamp[] = [];
    for (const seed of joinSeeds(seeds, hop)) lamps.push(...lampsOf(seed, measure, crops, fps));
    return episodesOf(lamps, measure, crops, t0, fps);
}

/**
 * Warm light. Green counts nearly as much as red, because beside a lit brake
 * light the red channel is often full and an amber flash shows in green.
 */
export function lampness(r: number, g: number, b: number): number {
    return r + 0.8 * g - 1.2 * b;
}

/** How alike the inner part of each crop is to the one half a second later. */
function likenessOf(crops: readonly Uint8Array[], fps: number): Float32Array {
    const small = crops.map((crop) => {
        const out = new Float32Array(12 * 8);
        let mean = 0;
        for (let i = 0; i < out.length; i += 1) {
            const o = ((4 + 2 * Math.floor(i / 12)) * GRID_W + 4 + 2 * (i % 12)) * 3;
            let sum = 0;
            for (const d of [0, 3, GRID_W * 3, GRID_W * 3 + 3]) {
                sum += crop[o + d]! + crop[o + d + 1]! + crop[o + d + 2]!;
            }
            out[i] = sum;
            mean += sum / out.length;
        }
        let norm = 0;
        for (let i = 0; i < out.length; i += 1) {
            out[i]! -= mean;
            norm += out[i]! ** 2;
        }
        norm = Math.sqrt(norm) || 1;
        for (let i = 0; i < out.length; i += 1) out[i]! /= norm;
        return out;
    });
    const lag = Math.max(1, Math.round(fps / 2));
    return Float32Array.from({ length: crops.length }, (_, i) => {
        const a = Math.max(0, Math.min(crops.length - 1 - lag, i - (lag >> 1)));
        let dot = 0;
        for (let c = 0; c < small[a]!.length; c += 1) dot += small[a]![c]! * small[a + lag]![c]!;
        return dot;
    });
}

/** The lamp measure of every cell, less what the whole crop gains, lightly blurred. */
function lampMeasure(crops: readonly Uint8Array[]): Float32Array {
    const raw = new Float32Array(crops.length * CELLS);
    crops.forEach((crop, i) => {
        let sum = 0;
        for (let c = 0; c < CELLS; c += 1) {
            const v = lampness(crop[c * 3]!, crop[c * 3 + 1]!, crop[c * 3 + 2]!);
            raw[i * CELLS + c] = v;
            sum += v;
        }
        const mean = sum / CELLS;
        for (let c = 0; c < CELLS; c += 1) raw[i * CELLS + c]! -= mean;
    });
    // The blur keeps the signal of a lamp that shifts by a cell.
    const across = new Float32Array(raw.length);
    for (let o = 0; o < raw.length; o += GRID_W) {
        across[o] = (3 * raw[o]! + raw[o + 1]!) / 4;
        for (let x = o + 1; x < o + GRID_W - 1; x += 1) across[x] = (raw[x - 1]! + 2 * raw[x]! + raw[x + 1]!) / 4;
        const e = o + GRID_W - 1;
        across[e] = (3 * raw[e]! + raw[e - 1]!) / 4;
    }
    for (let i = 0; i < crops.length; i += 1) {
        for (let y = 0; y < GRID_H; y += 1) {
            const mid = (i * GRID_H + y) * GRID_W;
            const up = y > 0 ? mid - GRID_W : mid;
            const down = y < GRID_H - 1 ? mid + GRID_W : mid;
            for (let x = 0; x < GRID_W; x += 1) {
                raw[mid + x] = (across[up + x]! + 2 * across[mid + x]! + across[down + x]!) / 4;
            }
        }
    }
    return raw;
}

interface Basis {
    hz: number[];
    cos: Float32Array[];
    sin: Float32Array[];
    /** Removes offset and trend. */
    ramp: Float32Array;
    rampNorm: number;
}

function basisOf(length: number, fps: number): Basis {
    const hz: number[] = [];
    const cos: Float32Array[] = [];
    const sin: Float32Array[] = [];
    for (let f = MIN_HZ; f <= MAX_HZ + 1e-6; f += HZ_STEP) {
        hz.push(f);
        cos.push(Float32Array.from({ length }, (_, i) => Math.cos((2 * Math.PI * f * i) / fps)));
        sin.push(Float32Array.from({ length }, (_, i) => Math.sin((2 * Math.PI * f * i) / fps)));
    }
    const ramp = Float32Array.from({ length }, (_, i) => i - (length - 1) / 2);
    return { hz, cos, sin, ramp, rampNorm: ramp.reduce((s, v) => s + v * v, 0) };
}

function detrend(x: Float32Array, { ramp, rampNorm }: Basis): number {
    let mean = 0;
    for (let i = 0; i < x.length; i += 1) mean += x[i]!;
    mean /= x.length;
    let slope = 0;
    for (let i = 0; i < x.length; i += 1) slope += (x[i]! - mean) * ramp[i]!;
    slope /= rampNorm;
    let energy = 0;
    for (let i = 0; i < x.length; i += 1) {
        x[i] = x[i]! - mean - slope * ramp[i]!;
        energy += x[i]! * x[i]!;
    }
    return energy;
}

interface Rhythm {
    k: number;
    re: number;
    im: number;
    share: number;
    amp: number;
}

function rhythmOf(x: Float32Array, energy: number, basis: Basis): Rhythm {
    let best = { k: 0, re: 0, im: 0, share: 0, amp: 0 };
    for (let k = 0; k < basis.hz.length; k += 1) {
        const c = basis.cos[k]!;
        const s = basis.sin[k]!;
        let re = 0;
        let im = 0;
        for (let i = 0; i < x.length; i += 1) {
            re += x[i]! * c[i]!;
            im += x[i]! * s[i]!;
        }
        const power = re * re + im * im;
        const share = (2 * power) / x.length / (energy || 1);
        if (share > best.share) {
            best = { k, re, im, share: Math.min(1, share), amp: (2 * Math.sqrt(power)) / x.length };
        }
    }
    return best;
}

const strength = (r: Rhythm) => r.share * Math.min(r.amp, 50);

function seedsIn(measure: Float32Array, from: number, length: number, basis: Basis): Seed[] {
    const x = new Float32Array(length);
    // A sine of amplitude A has a variance of A*A/2.
    const minEnergy = ((MIN_AMP * MIN_AMP) / 2) * length;
    const hits = new Map<number, Rhythm>();
    for (let c = TOP_ROW * GRID_W; c < BOTTOM_ROW * GRID_W; c += 1) {
        for (let i = 0; i < length; i += 1) x[i] = measure[(from + i) * CELLS + c]!;
        const energy = detrend(x, basis);
        if (energy < minEnergy) continue;
        const r = rhythmOf(x, energy, basis);
        if (r.share >= MIN_RHYTHM && r.amp >= MIN_AMP) hits.set(c, r);
    }
    if (hits.size === 0) return [];
    // Much of the crop pulsing at once is passing shade or a shaking picture.
    if (hits.size > (BOTTOM_ROW - TOP_ROW) * GRID_W * 0.3) return [];

    const seeds: Seed[] = [];
    const used = new Set<number>();
    for (const [seed, s] of [...hits].sort((a, b) => strength(b[1]) - strength(a[1]))) {
        if (seeds.length >= MAX_SEEDS) break;
        if (used.has(seed)) continue;
        const cells = [seed];
        used.add(seed);
        for (let i = 0; i < cells.length; i += 1) {
            const c = cells[i]!;
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    const col = (c % GRID_W) + dx;
                    if (col < 0 || col >= GRID_W) continue;
                    const o = c + dy * GRID_W + dx;
                    const h = hits.get(o);
                    if (!h || used.has(o) || Math.abs(h.k - s.k) > 2 || h.amp < s.amp * 0.5) continue;
                    const agree = (h.re * s.re + h.im * s.im) / (Math.hypot(h.re, h.im) * Math.hypot(s.re, s.im));
                    if (agree < 0.6) continue;
                    used.add(o);
                    cells.push(o);
                }
            }
        }
        if (cells.length < 2 || cells.length > CELLS * MAX_LAMP_SHARE) continue;
        seeds.push({ from, to: from + length, cells, hz: basis.hz[s.k]!, score: strength(s) });
    }
    return seeds;
}

/** Joins what overlapping windows found of one lamp. */
function joinSeeds(seeds: readonly Seed[], hop: number): Seed[] {
    const groups: Seed[][] = [];
    for (const seed of [...seeds].sort((a, b) => b.score - a.score)) {
        const [x, y] = centerOf(seed.cells);
        const group = groups.find((g) => {
            const [gx, gy] = centerOf(g[0]!.cells);
            return (
                Math.abs(gx - x) < 0.15 &&
                Math.abs(gy - y) < 0.2 &&
                g.some((o) => seed.from <= o.to + hop && seed.to >= o.from - hop)
            );
        });
        if (group) group.push(seed);
        else groups.push([seed]);
    }
    return groups.map((g) => ({
        ...g[0]!,
        from: Math.min(...g.map((s) => s.from)),
        to: Math.max(...g.map((s) => s.to)),
    }));
}

function signalOf(measure: Float32Array, cells: readonly number[], n: number): Float32Array {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
        let sum = 0;
        for (const c of cells) sum += measure[i * CELLS + c]!;
        out[i] = sum / cells.length;
    }
    return out;
}

function percentile(values: ArrayLike<number>, share: number): number {
    const sorted = Array.from(values).sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!;
}

/** `signal` less its running mean over a little more than one period. */
function highPassed(signal: Float32Array, period: number): Float32Array {
    const reach = Math.max(2, Math.round(period * 0.6));
    const n = signal.length;
    const sum = new Float64Array(n + 1);
    for (let i = 0; i < n; i += 1) sum[i + 1] = sum[i]! + signal[i]!;
    return Float32Array.from({ length: n }, (_, i) => {
        const lo = Math.max(0, i - reach);
        const hi = Math.min(n, i + reach + 1);
        return signal[i]! - (sum[hi]! - sum[lo]!) / (hi - lo);
    });
}

/** The rhythm near `hz` that best explains `wave` between `from` and `to`. */
function fitRhythm(wave: Float32Array, from: number, to: number, hz: number, fps: number, slack = 0.12) {
    const n = to - from;
    let mean = 0;
    for (let i = from; i < to; i += 1) mean += wave[i]! / n;
    let energy = 0;
    for (let i = from; i < to; i += 1) energy += (wave[i]! - mean) ** 2;
    let best = { hz, share: 0, amp: 0 };
    for (let k = -6; k <= 6; k += 1) {
        const f = hz * (1 + (slack * k) / 6);
        const w = (2 * Math.PI * f) / fps;
        let re = 0;
        let im = 0;
        for (let i = 0; i < n; i += 1) {
            const v = wave[from + i]! - mean;
            re += v * Math.cos(w * i);
            im += v * Math.sin(w * i);
        }
        const power = re * re + im * im;
        const share = (2 * power) / n / (energy || 1);
        if (share > best.share) {
            best = { hz: f, share: Math.min(1, share), amp: (2 * Math.sqrt(power)) / n };
        }
    }
    return best;
}

/** Stretches around the seed in which its rhythm holds. */
function activeSpans(wave: Float32Array, seed: Seed, fps: number): [number, number][] {
    const n = wave.length;
    const length = Math.min(n, Math.round((2.5 * fps) / seed.hz) + 2);
    const lo = Math.max(0, seed.from - length);
    const hi = Math.min(n, seed.to + length);
    const spans: [number, number][] = [];
    for (let at = lo; ; at += 2) {
        const from = Math.min(at, hi - length);
        const r = fitRhythm(wave, from, from + length, seed.hz, fps, 0.1);
        if (r.share >= MIN_RHYTHM && r.amp >= MIN_AMP * 0.8) {
            const last = spans[spans.length - 1];
            if (last && from <= last[1]) last[1] = from + length;
            else spans.push([from, from + length]);
        }
        if (from >= hi - length) break;
    }
    return spans;
}

interface Flash {
    on: number;
    off: number;
}

/** Lit stretches of `wave` that stand out by at least half of `amp`. */
function flashesOf(wave: Float32Array, from: number, to: number, amp: number, period: number): Flash[] {
    const flashes: Flash[] = [];
    let on = -1;
    for (let i = from; i < to; i += 1) {
        if (on < 0 && wave[i]! > amp * 0.4) on = i;
        else if (on >= 0 && wave[i]! < amp * 0.1) {
            flashes.push({ on, off: i });
            on = -1;
        }
    }
    if (on >= 0) flashes.push({ on, off: to });
    // A brief dip inside one flash does not split it.
    const merged: Flash[] = [];
    for (const f of flashes) {
        const prev = merged[merged.length - 1];
        if (prev && f.on - prev.off <= 1 && f.off - prev.on <= period * 0.8) prev.off = f.off;
        else merged.push({ ...f });
    }
    return merged.filter((f) => f.off - f.on <= period * 0.9);
}

/** The longest run of flashes at an even pace. */
function steadyRun(flashes: readonly Flash[], period: number): Flash[] {
    let best: Flash[] = [];
    let run: Flash[] = [];
    for (const flash of flashes) {
        const prev = run[run.length - 1];
        const gap = prev ? flash.on - prev.on : 0;
        const fits = prev !== undefined && gap > period * 0.6 && gap < period * 1.45;
        run = fits ? [...run, flash] : [flash];
        if (run.length > best.length) best = run;
    }
    return best;
}

function lampsOf(seed: Seed, measure: Float32Array, crops: readonly Uint8Array[], fps: number): Lamp[] {
    const signal = signalOf(measure, seed.cells, crops.length);
    const wave = highPassed(signal, fps / seed.hz);
    return activeSpans(wave, seed, fps).flatMap(([from, to]) => {
        const lamp = judgeLamp(seed, wave, from, to, measure, crops, fps);
        return lamp ? [lamp] : [];
    });
}

const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
const meanOf = (values: readonly number[]) => values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);

/** The most lamp-like cell around the lamp's core in one crop. */
function peakColor(crop: Uint8Array, core: readonly number[]): [number, number, number] {
    let best = core[0]!;
    let peak = Number.NEGATIVE_INFINITY;
    for (const c of core) {
        const v = lampness(crop[c * 3]!, crop[c * 3 + 1]!, crop[c * 3 + 2]!);
        if (v > peak) {
            peak = v;
            best = c;
        }
    }
    return [crop[best * 3]!, crop[best * 3 + 1]!, crop[best * 3 + 2]!];
}

function around(cell: number): number[] {
    const out: number[] = [];
    for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
            const x = (cell % GRID_W) + dx;
            const y = Math.floor(cell / GRID_W) + dy;
            if (x >= 0 && x < GRID_W && y >= 0 && y < GRID_H) out.push(y * GRID_W + x);
        }
    }
    return out;
}

/** Color of the lit lamp and the light its flash adds. */
function lightOf(crops: readonly Uint8Array[], cell: number, lit: readonly number[], dark: readonly number[]) {
    const core = around(cell);
    const avg = (at: readonly number[]) => {
        const colors = at.map((j) => peakColor(crops[j]!, core));
        return [0, 1, 2].map((k) => meanOf(colors.map((c) => c[k]!)));
    };
    const on = avg(lit);
    const off = avg(dark);
    return { on, added: on.map((v, k) => v - off[k]!) };
}

/** Whether the light is red or amber and its flash adds more warmth than blue. */
function isLampLight({ on, added }: { on: number[]; added: number[] }): boolean {
    const [r, g, b] = on as [number, number, number];
    const [dr, dg, db] = added as [number, number, number];
    if (r < 150 || r < g - 10 || r - b < 45) return false;
    const gain = Math.max(dr, dg);
    // Beside a lit brake light a flash adds little red and takes blue away.
    const warmGain = gain - 0.5 * Math.min(db, 0);
    return gain >= 12 && warmGain >= 22 && db < gain * 0.8;
}

function judgeLamp(
    seed: Seed,
    wave: Float32Array,
    from: number,
    to: number,
    measure: Float32Array,
    crops: readonly Uint8Array[],
    fps: number,
): Lamp | null {
    const rough = fitRhythm(wave, from, to, seed.hz, fps);
    const period = fps / rough.hz;
    const run = steadyRun(flashesOf(wave, from, to, rough.amp, period), period);
    if (run.length < MIN_FLASHES) return null;
    const start = run[0]!.on;
    const end = run[run.length - 1]!.off;
    const gaps = run.slice(1).map((f, i) => f.on - run[i]!.on);
    const meanGap = meanOf(gaps);
    const jitter = meanOf(gaps.map((g) => Math.abs(g - meanGap))) / meanGap;
    const inner = run.slice(0, -1);
    const duty = meanOf(inner.map((f) => f.off - f.on)) / meanGap;
    if (jitter > 0.2 || duty < 0.2 || duty > 0.8) return null;

    // Whole cycles only, so the fit does not depend on where the run was cut.
    const rhythm = fitRhythm(wave, start, run[run.length - 1]!.on, fps / meanGap, fps, 0.1);
    if (rhythm.hz < MIN_HZ - 0.05 || rhythm.hz > MAX_HZ + 0.1) return null;

    const lit: number[] = [];
    const dark: number[] = [];
    const swings: number[] = [];
    inner.forEach((f, i) => {
        const on = range(f.on, f.off);
        const off = range(f.off, run[i + 1]!.on);
        lit.push(...on);
        dark.push(...off);
        swings.push(meanOf(on.map((j) => wave[j]!)) - meanOf(off.map((j) => wave[j]!)));
    });
    lit.push(...range(run[run.length - 1]!.on, end));
    const swing = meanOf(swings);
    // Every flash of a lamp is about as bright as the others.
    const even = percentile(swings, 0.25) / swing;
    if (swing < MIN_SWING || even < 0.5) return null;
    // Over many flashes a small error in the rate smears the fit.
    let steadiness = rhythm.share;
    if (run.length > 6) {
        const parts = range(0, run.length - 4)
            .filter((i) => i % 2 === 0)
            .map((i) => fitRhythm(wave, run[i]!.on, run[i + 4]!.on, rhythm.hz, fps, 0.06).share);
        steadiness = Math.max(steadiness, meanOf(parts));
    }
    if (steadiness < MIN_STEADINESS) return null;

    const light = lightOf(crops, seed.cells[0]!, lit, dark);
    if (!isLampLight(light)) return null;

    // The rest of the vehicle keeps still while the lamp flashes.
    const box = boundsOf(seed.cells);
    let restless = 0;
    let counted = 0;
    const step = Math.max(1, Math.floor(lit.length / 12));
    const pick = (at: number[]) => at.filter((_, i) => i % step === 0);
    const [someLit, someDark] = [pick(lit), pick(dark)];
    for (let c = 0; c < CELLS; c += 2) {
        const col = c % GRID_W;
        const row = Math.floor(c / GRID_W);
        // The other lamp may flash along.
        if (row >= box.top - 2 && row <= box.bottom + 2) continue;
        if (col < 2 || col >= GRID_W - 2) continue;
        const at = (j: number) => measure[j * CELLS + c]!;
        counted += 1;
        if (Math.abs(meanOf(someLit.map(at)) - meanOf(someDark.map(at))) > swing * 0.4) restless += 1;
    }
    if (counted > 0 && restless / counted > 0.12) return null;

    const quality =
        0.25 * Math.min(1, swing / 70) +
        0.4 * Math.min(1, Math.max(0, (steadiness - 0.4) / 0.45)) +
        0.15 * Math.max(0, 1 - jitter / 0.2) +
        0.2 * Math.min(1, (run.length - 2) / 4);
    if (quality < MIN_QUALITY) return null;
    return { start, end, cells: seed.cells, hz: rhythm.hz, swing, quality, wave };
}

function boundsOf(cells: readonly number[]) {
    let left = GRID_W;
    let right = 0;
    let top = GRID_H;
    let bottom = 0;
    for (const c of cells) {
        const col = c % GRID_W;
        const row = Math.floor(c / GRID_W);
        left = Math.min(left, col);
        right = Math.max(right, col);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
    }
    return { left, right, top, bottom };
}

function centerOf(cells: readonly number[]): [number, number] {
    return [
        meanOf(cells.map((c) => ((c % GRID_W) + 0.5) / GRID_W)),
        meanOf(cells.map((c) => (Math.floor(c / GRID_W) + 0.5) / GRID_H)),
    ];
}

function rectOf(cells: readonly number[]): Rect {
    const { left, right, top, bottom } = boundsOf(cells);
    return { x: left / GRID_W, y: top / GRID_H, w: (right - left + 1) / GRID_W, h: (bottom - top + 1) / GRID_H };
}

function correlation(a: Float32Array, b: Float32Array, from: number, to: number): number {
    let ma = 0;
    let mb = 0;
    const n = to - from;
    for (let i = from; i < to; i += 1) {
        ma += a[i]! / n;
        mb += b[i]! / n;
    }
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let i = from; i < to; i += 1) {
        ab += (a[i]! - ma) * (b[i]! - mb);
        aa += (a[i]! - ma) ** 2;
        bb += (b[i]! - mb) ** 2;
    }
    return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/**
 * A second lamp that flashes in step with `lamp` but was too faint to be
 * found on its own, as the far lamp of a vehicle seen at an angle often is.
 */
function partnerOf(lamp: Lamp, measure: Float32Array, crops: readonly Uint8Array[], fps: number): number[] | null {
    const [cx, cy] = centerOf(lamp.cells);
    const reach = Math.round(GRID_H * 0.15);
    const row0 = Math.floor(cy * GRID_H);
    const lit: number[] = [];
    const dark: number[] = [];
    for (let i = lamp.start; i < lamp.end; i += 1) (lamp.wave[i]! > 0 ? lit : dark).push(i);
    if (lit.length < 3 || dark.length < 3) return null;
    const swings = new Map<number, number>();
    for (let row = Math.max(TOP_ROW, row0 - reach); row <= Math.min(BOTTOM_ROW - 1, row0 + reach); row += 1) {
        for (let col = 0; col < GRID_W; col += 1) {
            if (Math.abs((col + 0.5) / GRID_W - cx) < MIN_PAIR_GAP) continue;
            const c = row * GRID_W + col;
            const at = (j: number) => measure[j * CELLS + c]!;
            const swing = meanOf(lit.map(at)) - meanOf(dark.map(at));
            if (swing >= Math.max(MIN_AMP, lamp.swing * 0.3)) swings.set(c, swing);
        }
    }
    const best = [...swings].sort((a, b) => b[1] - a[1])[0];
    if (!best) return null;
    const [bx, by] = [best[0] % GRID_W, Math.floor(best[0] / GRID_W)];
    const cells = [...swings]
        .filter(
            ([c, v]) =>
                v >= best[1] * 0.5 && Math.abs((c % GRID_W) - bx) <= 4 && Math.abs(Math.floor(c / GRID_W) - by) <= 2,
        )
        .map(([c]) => c);
    const wave = highPassed(signalOf(measure, cells, crops.length), fps / lamp.hz);
    if (correlation(lamp.wave, wave, lamp.start, lamp.end) < 0.65) return null;
    return isLampLight(lightOf(crops, best[0], lit, dark)) ? cells : null;
}

function episodesOf(
    lamps: readonly Lamp[],
    measure: Float32Array,
    crops: readonly Uint8Array[],
    t0: number,
    fps: number,
): BlinkEpisode[] {
    const sideOf = (lamp: Lamp) => {
        const [x] = centerOf(lamp.cells);
        return x < SIDE_REACH ? "left" : x > 1 - SIDE_REACH ? "right" : null;
    };
    const ranked = [...lamps].sort((a, b) => b.quality * b.swing - a.quality * a.swing);
    const taken: Lamp[] = [];
    const out: BlinkEpisode[] = [];
    const shared = (a: Lamp, b: Lamp) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
    const episode = (group: Lamp[], direction: SignalDirection, cells: number[][]): BlinkEpisode => {
        const start = Math.min(...group.map((l) => l.start));
        const end = Math.max(...group.map((l) => l.end));
        const quality = meanOf(group.map((l) => l.quality));
        return {
            start: t0 + start / fps,
            end: t0 + end / fps,
            direction,
            lamps: cells.map(rectOf).sort((a, b) => a.x - b.x),
            confidence: Math.round((0.5 + 0.49 * Math.min(1, quality)) * 100) / 100,
        };
    };
    for (const lamp of ranked) {
        if (taken.some((o) => shared(o, lamp) > 0)) continue;
        taken.push(lamp);
        const side = sideOf(lamp);
        const [x, y] = centerOf(lamp.cells);
        const others = ranked.filter(
            (o) =>
                o !== lamp &&
                Math.abs(centerOf(o.cells)[0] - x) >= MIN_PAIR_GAP &&
                shared(o, lamp) > 0.5 * Math.min(o.end - o.start, lamp.end - lamp.start) &&
                Math.abs(o.hz - lamp.hz) < 0.25,
        );
        // The pair of lamps on one end of the vehicle sits at about one height.
        const level = (o: Lamp) => Math.abs(centerOf(o.cells)[1] - y);
        const paired = others
            .sort((a, b) => level(a) - level(b))
            .map((o) => ({
                o,
                together: correlation(lamp.wave, o.wave, Math.max(lamp.start, o.start), Math.min(lamp.end, o.end)),
            }));
        const mate = paired.find((p) => p.together > 0.5);
        if (mate) {
            taken.push(mate.o);
            out.push(episode([lamp, mate.o], "hazard", [lamp.cells, mate.o.cells]));
            continue;
        }
        // Lamps flashing in turn belong to emergency and work vehicles.
        if (paired.some((p) => p.together < -0.5 && p.o.swing > lamp.swing * 0.5)) continue;
        if (!side) continue;
        const partner = partnerOf(lamp, measure, crops, fps);
        out.push(partner ? episode([lamp], "hazard", [lamp.cells, partner]) : episode([lamp], side, [lamp.cells]));
    }
    return out.sort((a, b) => a.start - b.start);
}
