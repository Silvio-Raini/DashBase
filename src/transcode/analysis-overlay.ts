// Burns the video analysis into exported frames. The export preview paints
// through the same functions, so both place the overlay alike.

import { type FileSegment, sliceTripChannelForRange } from "../export-range.js";
import type { Channel } from "../parsers/types.js";
import { lowerBoundBy, upperBoundBy } from "../sorted-search.js";
import type { Trip } from "../trips.js";
import {
    type AnalysisContext,
    type AnalysisPaint,
    type AnalysisScale,
    drawAnalysisFrame,
    type FramePlacement,
} from "../video-analysis/draw.js";
import { type AnalysisTimeline, createTimeline, frameAt } from "../video-analysis/timeline.js";
import type { AnalysisFrame, VideoAnalysis } from "../video-analysis/types.js";
import type { PictureOverlay, PictureView } from "./compose.js";
import type { OverlayLocaleScript } from "./overlay-styles.js";

/** A decoded frame can begin shortly before its slice does. */
const TRIM_MARGIN_SEC = 1;
const MATCH_EPSILON_SEC = 1e-6;
/** Line and label sizes at a reference side of 1080 px. */
const REFERENCE_SIDE = 1080;
const LINE_AT_REFERENCE = 3;
const FONT_AT_REFERENCE = 20;
/** Smaller camera windows shrink their lines less than their picture. */
const MIN_TILE_SHARE = 0.6;
/** Labels below this share of the reference size are unreadable. */
const MIN_LABEL_TILE_SIDE = 0.3;

/** The analysis of one file slice. Slices are matched by their placement,
 *  because File identity does not survive the way into a worker. */
export interface AnalysisSegment {
    tripStart: number;
    startInFile: number;
    endInFile: number;
    timeline: AnalysisTimeline;
}

/** Plain data for the transcode worker. */
export interface AnalysisBurnIn {
    paint: AnalysisPaint;
    localeScript: OverlayLocaleScript;
    segments: Partial<Record<Channel, AnalysisSegment[]>>;
}

/** The samples needed around [fromSec, toSec], keeping the spacing of the whole analysis. */
export function trimTimeline(timeline: AnalysisTimeline, fromSec: number, toSec: number): AnalysisTimeline {
    const key = (frame: AnalysisFrame) => frame.t;
    const first = Math.max(0, upperBoundBy(timeline.frames, fromSec - TRIM_MARGIN_SEC, key) - 1);
    const last = Math.min(timeline.frames.length, lowerBoundBy(timeline.frames, toSec + TRIM_MARGIN_SEC, key) + 1);
    return { ...timeline, frames: timeline.frames.slice(first, last) };
}

/** Collects the analysis of every slice the range covers; null when none has any. */
export function buildAnalysisBurnIn(
    trip: Trip,
    channels: readonly Channel[],
    startSec: number,
    endSec: number,
    analysisOf: (file: File) => VideoAnalysis | null,
    paint: () => AnalysisPaint,
    localeScript: OverlayLocaleScript,
): AnalysisBurnIn | null {
    const segments: AnalysisBurnIn["segments"] = {};
    const timelines = new Map<File, AnalysisTimeline | null>();
    let hasAny = false;
    for (const channel of channels) {
        const found: AnalysisSegment[] = [];
        for (const { file, tripStart, startInFile, endInFile } of sliceTripChannelForRange(
            trip,
            channel,
            startSec,
            endSec,
        )) {
            let timeline = timelines.get(file);
            if (timeline === undefined) {
                const analysis = analysisOf(file);
                timeline = analysis ? createTimeline(analysis) : null;
                timelines.set(file, timeline);
            }
            if (!timeline) continue;
            const trimmed = trimTimeline(timeline, startInFile, endInFile);
            if (trimmed.frames.length === 0) continue;
            found.push({ tripStart, startInFile, endInFile, timeline: trimmed });
            hasAny = true;
        }
        if (found.length > 0) segments[channel] = found;
    }
    return hasAny ? { paint: structuredClone(paint()), localeScript, segments } : null;
}

/** The analysis that belongs to one slice of the pipeline. */
export function analysisForSegment(
    burnIn: AnalysisBurnIn | null | undefined,
    channel: Channel,
    segment: Pick<FileSegment, "tripStart" | "startInFile" | "endInFile">,
): AnalysisSegment | null {
    const near = (a: number, b: number) => Math.abs(a - b) < MATCH_EPSILON_SEC;
    return (
        burnIn?.segments[channel]?.find(
            (entry) =>
                near(entry.tripStart, segment.tripStart) &&
                near(entry.startInFile, segment.startInFile) &&
                near(entry.endInFile, segment.endInFile),
        ) ?? null
    );
}

/** Maps analysis pixels onto the canvas, through crop, reflection and fit. */
export function analysisPlacement(width: number, height: number, view: PictureView): FramePlacement {
    const { source, dest, flip } = view;
    const scaleX = dest.w / (source.wPct * width);
    const scaleY = dest.h / (source.hPct * height);
    const left = source.xPct * width * scaleX;
    const top = source.yPct * height * scaleY;
    return {
        x: flip?.horizontal ? dest.x + dest.w + left : dest.x - left,
        y: flip?.vertical ? dest.y + dest.h + top : dest.y - top,
        scaleX: flip?.horizontal ? -scaleX : scaleX,
        scaleY: flip?.vertical ? -scaleY : scaleY,
    };
}

/**
 * Sizes follow the shorter side of the whole output, so they look alike at any
 * resolution. `tileShare` is the share of that side a camera window takes.
 */
export function analysisScale(outputSide: number, tileShare = 1): AnalysisScale {
    const factor = (outputSide / REFERENCE_SIDE) * Math.min(1, Math.max(MIN_TILE_SHARE, tileShare));
    return {
        line: LINE_AT_REFERENCE * factor,
        font: tileShare < MIN_LABEL_TILE_SIDE ? 0 : FONT_AT_REFERENCE * factor,
    };
}

/** Share of the output's shorter side that one window of several cameras takes. */
export function tileShareOf(view: PictureView, outputSide: number): number {
    return Math.min(view.dest.w, view.dest.h) / Math.max(1, outputSide);
}

/** Paints the analysis at `fileSec` inside the picture. Returns how much was drawn. */
export function paintAnalysisAt(
    ctx: AnalysisContext,
    timeline: AnalysisTimeline,
    fileSec: number,
    view: PictureView,
    paint: AnalysisPaint,
    scale: AnalysisScale,
): number {
    const { dest } = view;
    if (dest.w <= 0 || dest.h <= 0 || timeline.width <= 0 || timeline.height <= 0) return 0;
    const frame = frameAt(timeline, fileSec);
    if (!frame) return 0;
    const place = analysisPlacement(timeline.width, timeline.height, view);
    ctx.save();
    ctx.beginPath();
    ctx.rect(dest.x, dest.y, dest.w, dest.h);
    ctx.clip();
    // The renderer puts a label below its box near canvas y = 0, so that edge
    // has to be the top of the picture.
    ctx.translate(dest.x, dest.y);
    // The frame size tells the renderer where the middle of the road lies.
    const local = {
        ...place,
        x: place.x - dest.x,
        y: place.y - dest.y,
        width: timeline.width,
        height: timeline.height,
    };
    const drawn = drawAnalysisFrame(ctx, frame, local, paint, scale);
    ctx.restore();
    return drawn;
}

/** Overlay for one exported frame, at its time on the content axis. */
export function analysisOverlayAt(
    burnIn: AnalysisBurnIn,
    segment: AnalysisSegment | null,
    contentSec: number,
    outputW: number,
    outputH: number,
    isTile = false,
): PictureOverlay | null {
    if (!segment) return null;
    const fileSec = contentSec - segment.tripStart;
    const side = Math.min(outputW, outputH);
    return (ctx, view) => {
        const scale = analysisScale(side, isTile ? tileShareOf(view, side) : 1);
        paintAnalysisAt(ctx, segment.timeline, fileSec, view, burnIn.paint, scale);
    };
}
