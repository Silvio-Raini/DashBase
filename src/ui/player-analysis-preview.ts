// Shows in the export preview what the video analysis option burns in.

import { createLogger } from "../log.js";
import type { Channel } from "../parsers/types.js";
import { analysisScale, paintAnalysisAt, tileShareOf } from "../transcode/analysis-overlay.js";
import type { PictureView } from "../transcode/compose.js";
import type { AnalysisPaint } from "../video-analysis/draw.js";
import { cloudPanelIsSimple } from "./cloud-approve.js";
import { ALL_CHANNELS, channelPlayers, channelTileFor, dom, forEachVideoSlot } from "./dom.js";
import { analysisExportPaint, analysisTimelineOf, isAnalysisInExport } from "./export-analysis.js";
import { exportPanelState, subscribeExportState } from "./export-state.js";
import { tileMapping } from "./player-blur.js";
import {
    type ChannelPresentedFrame,
    channelPresentedFrame,
    samePresentedFrame,
    subscribePlayerFrames,
} from "./player-frame-time.js";
import { activeTrip, state, visibleChannels } from "./state.js";

const log = createLogger("analysis-preview");

interface TilePreview {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    lastFrame: ChannelPresentedFrame | null;
    lastKey: string;
}

const previews = new Map<Channel, TilePreview>();
let paint: AnalysisPaint | null = null;
let epoch = 0;
let rafId = 0;

export function initPlayerAnalysisPreview(): void {
    subscribeExportState(sync);
    subscribePlayerFrames(schedulePaint);
    forEachVideoSlot((video, channel) => {
        const wake = (): void => {
            if (video === channelPlayers[channel]) schedulePaint();
        };
        for (const event of ["play", "pause", "timeupdate", "seeked", "loadeddata", "emptied", "resize"]) {
            video.addEventListener(event, wake);
        }
    });
    if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(schedulePaint);
        observer.observe(dom.videoGrid);
        for (const channel of ALL_CHANNELS) observer.observe(channelTileFor(channel));
    }
}

function isPreviewOn(): boolean {
    return (
        state.exportModeOpen &&
        exportPanelState.outputKind === "video" &&
        !cloudPanelIsSimple() &&
        isAnalysisInExport(activeTrip(), visibleChannels())
    );
}

function sync(): void {
    epoch += 1;
    paint = isPreviewOn() ? analysisExportPaint() : null;
    const shown = paint ? visibleChannels() : [];
    for (const [channel, preview] of previews) {
        if (shown.includes(channel)) continue;
        preview.canvas.remove();
        previews.delete(channel);
    }
    for (const channel of shown) ensurePreview(channel);
    if (previews.size > 0) schedulePaint();
    else if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
    }
}

function ensurePreview(channel: Channel): void {
    let preview = previews.get(channel);
    if (!preview) {
        const canvas = document.createElement("canvas");
        canvas.className = "analysis-preview-canvas";
        canvas.setAttribute("aria-hidden", "true");
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        preview = { canvas, ctx, lastFrame: null, lastKey: "" };
        previews.set(channel, preview);
    }
    // Above the blur patches, as in the exported frame.
    const tile = channelTileFor(channel);
    const blur = tile.querySelector(":scope > .blur-preview-canvas");
    if (blur) {
        if (blur.nextElementSibling !== preview.canvas) blur.after(preview.canvas);
    } else if (preview.canvas.parentElement !== tile) tile.append(preview.canvas);
}

function schedulePaint(): void {
    if (!rafId && previews.size > 0) rafId = requestAnimationFrame(tick);
}

function tick(): void {
    rafId = 0;
    if (!paint) return;
    let isPlaying = false;
    try {
        for (const [channel, preview] of previews) {
            ensurePreview(channel);
            paintTile(channel, preview, paint);
            if (!channelTileFor(channel).hidden && !channelPlayers[channel].paused) isPlaying = true;
        }
    } catch (err) {
        log.warn("analysis preview stopped", { err: err instanceof Error ? err.message : String(err) });
        for (const preview of previews.values()) preview.canvas.remove();
        previews.clear();
        paint = null;
        return;
    }
    if (isPlaying) schedulePaint();
}

function paintTile(channel: Channel, preview: TilePreview, current: AnalysisPaint): void {
    const tile = channelTileFor(channel);
    const { canvas, ctx } = preview;
    // The crop editor shows the whole picture under its own transform.
    if (tile.hidden || tile.classList.contains("crop-editing")) {
        if (preview.lastKey === "") return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        preview.lastKey = "";
        return;
    }
    const frame = channelPresentedFrame(channel);
    // A seek keeps the old pixels on screen until the new frame arrives.
    if (!frame) return;
    const width = tile.clientWidth;
    const height = tile.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const side = Math.min(dom.videoGrid.clientWidth, dom.videoGrid.clientHeight) || Math.min(width, height);
    const key = `${epoch}:${width}:${height}:${dpr}:${side}`;
    if (key === preview.lastKey && samePresentedFrame(frame, preview.lastFrame)) return;
    preview.lastKey = key;
    preview.lastFrame = frame;

    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const timeline = analysisTimelineOf(frame.file);
    const mapping = timeline && tileMapping(channel, width, height);
    if (!timeline || !mapping) return;
    const view: PictureView = { source: mapping.view, dest: mapping.dest, flip: mapping.flip };
    const scale = analysisScale(side, previews.size > 1 ? tileShareOf(view, side) : 1);
    paintAnalysisAt(ctx, timeline, frame.fileSec, view, current, scale);
}
