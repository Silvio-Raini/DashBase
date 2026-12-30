import { cropImage, type Rect, type RgbImage } from "../plates/image.js";
import { probeMedia } from "../probe.js";
import type { GpsPoint } from "../store/types.js";
import { frameAt, regionFrames } from "./frames.js";
import { findTextRows, type TextRow } from "./locate.js";
import { type Axis, type Fix, pairAxes, parseAxes, parseFix, parseSpeed } from "./parse.js";
import { MAX_LINE_ASPECT, type TextLine, TextRecognizer } from "./recognize.js";
import { MIN_READINGS, type OverlayReading, trackFromReadings } from "./track.js";

export interface OverlayGpsInput {
    path: string;
    durationSec: number | null;
}

export interface OverlayGpsReader {
    /** Positions read from the picture; empty when none can be read reliably. */
    readOverlay(input: OverlayGpsInput): Promise<GpsPoint[]>;
}

export const localOverlayGpsReader: OverlayGpsReader = { readOverlay: readOverlayGps };

/** Cameras print their overlay near the bottom or the top edge. */
const BANDS = [
    { top: 0.72, height: 0.28 },
    { top: 0, height: 0.2 },
];
/** Shares of the duration searched for an overlay; a fix often arrives late. */
const PROBES = [0.6, 0.9, 0.3, 0.98, 0.1];
const MAX_ROWS_PER_BAND = 6;
const MAX_GLYPH_SHARE = 0.08;
const SAMPLE_SEC = 1;
const MIN_SAMPLE_SEC = 0.5;
const SHORT_CLIP_SAMPLES = 6;
/** Keeps samples at most 5 s apart up to an hour; the map hides the car in longer gaps. */
const MAX_SAMPLES = 720;
/** The worker runs one job at a time, so one recording may not hold it for long. */
const BUDGET_MS = 5 * 60 * 1000;

interface Row {
    /** Crop with margin, in frame pixels. */
    rect: Rect;
    glyphH: number;
    /** Word gaps in frame pixels, widest first. */
    cuts: number[];
}

interface ReadRow {
    row: Row;
    line: TextLine;
}

interface Located {
    /** Each row of the overlay and where it may lie in other frames. */
    areas: { area: Rect; row: Row }[];
    shape: string;
}

export async function readOverlayGps(input: OverlayGpsInput): Promise<GpsPoint[]> {
    const duration = input.durationSec ?? (await probeMedia(input.path))?.durationSec ?? 0;
    const plan = samplePlan(duration);
    if (!plan) return [];
    const recognizer = await TextRecognizer.open();
    if (!recognizer) throw new Error("overlay ocr model missing");
    const deadline = Date.now() + BUDGET_MS;
    try {
        const located = await locate(recognizer, input.path, plan, deadline);
        if (!located) return [];
        const region = bounds(located.areas.map(({ area }) => area));
        const readings: OverlayReading[] = [];
        const sampled: number[] = [];
        for await (const { t, image } of regionFrames(input.path, region, plan.stepSec, plan.count, deadline)) {
            sampled.push(t);
            const rows: ReadRow[] = [];
            for (const { area, row: seen } of located.areas) {
                const row = refit(image, region, area, seen.glyphH) ?? seen;
                const line = await readRow(recognizer, image, row, region);
                if (line) rows.push({ row, line });
            }
            const found = fixOf(rows);
            if (!found || found.fix.shape !== located.shape) continue;
            const { lat, lon, shape, stepDeg } = found.fix;
            readings.push({ t, lat, lon, shape, stepDeg, speedMps: speedOf(rows) });
        }
        return trackFromReadings(readings, sampled);
    } finally {
        await recognizer.close();
    }
}

interface SamplePlan {
    stepSec: number;
    count: number;
}

/** One sample a second, sparser on long recordings and a little denser on very short ones. */
export function samplePlan(durationSec: number): SamplePlan | null {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
    const wanted = Math.min(SAMPLE_SEC, Math.max(MIN_SAMPLE_SEC, durationSec / SHORT_CLIP_SAMPLES));
    const stepSec = Math.ceil(Math.max(wanted, durationSec / MAX_SAMPLES) * 100) / 100;
    // Stay clear of the very end, where seeking may find no frame.
    const count = Math.floor((durationSec - 0.1) / stepSec) + 1;
    return count >= MIN_READINGS ? { stepSec, count } : null;
}

async function locate(
    recognizer: TextRecognizer,
    path: string,
    plan: SamplePlan,
    deadline: number,
): Promise<Located | null> {
    const probes = new Set(PROBES.map((share) => Math.floor(share * (plan.count - 1)) * plan.stepSec));
    for (const t of probes) {
        if (Date.now() > deadline) return null;
        const frame = await frameAt(path, t);
        if (!frame) continue;
        const whole = { x: 0, y: 0, w: frame.width, h: frame.height };
        const maxGlyphH = Math.max(16, Math.round(Math.min(frame.width, frame.height) * MAX_GLYPH_SHARE));
        for (const band of BANDS) {
            const top = Math.round(band.top * frame.height);
            const image = cropImage(frame, { x: 0, y: top, w: frame.width, h: band.height * frame.height });
            if (!image) continue;
            const read: ReadRow[] = [];
            for (const candidate of findTextRows(image, maxGlyphH).slice(0, MAX_ROWS_PER_BAND)) {
                const row = rowInFrame(candidate, { x: 0, y: top }, whole);
                const line = await readRow(recognizer, frame, row, whole);
                if (!line) continue;
                read.push({ row, line });
                const fix = parseFix(line);
                if (fix) return { areas: [searchArea(row, frame)], shape: fix.shape };
            }
            const split = fixOf(read);
            if (split) return { areas: split.rows.map((row) => searchArea(row, frame)), shape: split.fix.shape };
        }
    }
    return null;
}

function rowInFrame(row: TextRow, origin: { x: number; y: number }, frame: Rect): Row {
    const padY = Math.max(2, row.glyphH * 0.3);
    const padX = Math.max(4, row.glyphH * 0.6);
    const rect = {
        x: origin.x + row.box.x - padX,
        y: origin.y + row.box.y - padY,
        w: row.box.w + 2 * padX,
        h: row.box.h + 2 * padY,
    };
    return { rect: clamp(rect, frame), glyphH: row.glyphH, cuts: row.gaps.map((gap) => origin.x + gap.x) };
}

/** Leaves room for text that shifts when a number gains or loses a digit. */
function searchArea(row: Row, frame: RgbImage): Located["areas"][number] {
    const dx = row.glyphH * 4;
    const dy = row.glyphH * 0.5;
    const { x, y, w, h } = row.rect;
    const whole = { x: 0, y: 0, w: frame.width, h: frame.height };
    return { area: clamp({ x: x - dx, y: y - dy, w: w + 2 * dx, h: h + 2 * dy }, whole), row };
}

/** Fits the crop to the text of this frame; empty margins lower the recognizer's confidence. */
function refit(image: RgbImage, region: Rect, area: Rect, glyphH: number): Row | null {
    const part = cropImage(image, { ...area, x: area.x - region.x, y: area.y - region.y });
    if (!part) return null;
    const middle = area.h / 2;
    const row = findTextRows(part, Math.ceil(glyphH * 1.5)).find(
        (candidate) =>
            candidate.glyphH >= glyphH * 0.7 && Math.abs(candidate.box.y + candidate.box.h / 2 - middle) < glyphH * 0.6,
    );
    return row ? rowInFrame(row, area, area) : null;
}

function clamp(rect: Rect, outer: Rect): Rect {
    const x = Math.max(outer.x, Math.floor(rect.x));
    const y = Math.max(outer.y, Math.floor(rect.y));
    const right = Math.min(outer.x + outer.w, Math.ceil(rect.x + rect.w));
    const bottom = Math.min(outer.y + outer.h, Math.ceil(rect.y + rect.h));
    return { x, y, w: right - x, h: bottom - y };
}

function bounds(rects: readonly Rect[]): Rect {
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y));
    const right = Math.max(...rects.map((r) => r.x + r.w));
    const bottom = Math.max(...rects.map((r) => r.y + r.h));
    return { x, y, w: right - x, h: bottom - y };
}

/** Reads a row of `frame`, whose top left corner lies at `origin`. */
async function readRow(recognizer: TextRecognizer, frame: RgbImage, row: Row, origin: Rect): Promise<TextLine | null> {
    const joined: TextLine = { text: "", confidence: [] };
    const parts = splitRow(row);
    if (parts.length === 0) return null;
    for (const part of parts) {
        const image = cropImage(frame, { ...part, x: part.x - origin.x, y: part.y - origin.y });
        if (!image) return null;
        const line = await recognizer.read(image);
        if (joined.text && line.text) {
            joined.text += " ";
            joined.confidence.push(1);
        }
        joined.text += line.text;
        joined.confidence.push(...line.confidence);
    }
    return joined;
}

function splitRow(row: Row): Rect[] {
    const { rect } = row;
    const limit = rect.h * MAX_LINE_ASPECT;
    const parts: Rect[] = [];
    let left = rect.x;
    const right = rect.x + rect.w;
    while (right - left > limit) {
        // A cut through a word could split a number.
        const cut = row.cuts
            .filter((x) => x > left + limit / 4 && x <= left + limit)
            .slice(0, 3)
            .sort((a, b) => b - a)[0];
        if (cut === undefined) {
            if (right - left > limit * 1.5) return [];
            break;
        }
        parts.push({ ...rect, x: left, w: cut - left });
        left = cut;
    }
    parts.push({ ...rect, x: left, w: right - left });
    return parts;
}

/** The position on one row, or latitude and longitude on two neighboring rows. */
function fixOf(rows: readonly ReadRow[]): { fix: Fix; rows: Row[] } | null {
    const found: { fix: Fix; rows: Row[] }[] = [];
    const singles: { axis: Axis; row: Row }[] = [];
    for (const { row, line } of rows) {
        const fix = parseFix(line);
        if (fix) {
            found.push({ fix, rows: [row] });
            continue;
        }
        const axes = parseAxes(line);
        if (axes.length === 1) singles.push({ axis: axes[0]!, row });
    }
    if (found.length === 0) {
        const ordered = singles.sort((a, b) => a.row.rect.y - b.row.rect.y || a.row.rect.x - b.row.rect.x);
        for (const [i, a] of ordered.entries()) {
            for (const b of ordered.slice(i + 1)) {
                if (!areNeighbors(a.row, b.row)) continue;
                // The order of two rows on screen says nothing, so latitude leads.
                const fix = a.axis.axis === "lat" ? pairAxes(a.axis, b.axis) : pairAxes(b.axis, a.axis);
                if (fix) found.push({ fix, rows: [a.row, b.row] });
            }
        }
    }
    return found.length === 1 ? found[0]! : null;
}

function areNeighbors(a: Row, b: Row): boolean {
    const h = Math.max(a.glyphH, b.glyphH);
    if (Math.min(a.glyphH, b.glyphH) < h * 0.7) return false;
    const dy = Math.abs(a.rect.y - b.rect.y);
    const dx = Math.max(a.rect.x, b.rect.x) - Math.min(a.rect.x + a.rect.w, b.rect.x + b.rect.w);
    if (dy < h * 0.5) return dx < h * 6;
    return dy < h * 3.5 && dx < 0;
}

function speedOf(rows: readonly ReadRow[]): number | null {
    const speeds = rows.map(({ line }) => parseSpeed(line)).filter((speed) => speed !== null);
    return speeds.length === 1 ? speeds[0]! : null;
}
