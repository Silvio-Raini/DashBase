// Draws the video analysis over each camera of the open recordings and hands
// it to the export.

import type { Channel } from "../parsers/types.js";
import { ALL_CHANNELS, channelTileFor } from "../ui/dom.js";
import { videoPresentedFrame } from "../ui/player-frame-time.js";
import {
    type AnalysisPaint,
    type AnalysisScale,
    drawAnalysisFrame,
    type FramePlacement,
} from "../video-analysis/draw.js";
import { coveredLanes, drawMarkings } from "../video-analysis/draw-markings.js";
import { setAnalysisExportSource } from "../video-analysis/export-source.js";
import { hasMarkings, withoutMarkings } from "../video-analysis/marking-settings.js";
import { visibleFrame } from "../video-analysis/settings.js";
import { frameAt } from "../video-analysis/timeline.js";
import { type AnalysisFrame, hasAnalysisContent } from "../video-analysis/types.js";
import { editorTileGeometry, isTileShowing } from "./editor-tile-view.js";
import { el } from "./elements.js";
import { shownPlateTime } from "./plate-hit.js";
import type { PlatePlayer } from "./plate-player.js";
import { type AnalysisKind, addAnalysisOverlay, createAnalysisLayer } from "./video-analysis.js";
import { offerAnalysisOptions } from "./video-analysis-panel.js";
import { analysisPaint, refreshAnalysisPaint } from "./video-analysis-settings.js";
import { clearLoadedAnalyses, loadAnalyses, loadedAnalysis } from "./video-analysis-store.js";
import { contentsOf, describeFrame, describeMarkings, framePlacement } from "./video-analysis-view.js";

/** Tiles narrower than this get thinner lines and no labels. */
const SMALL_TILE_PX = 320;

let unbind: (() => void) | null = null;

export function unbindVideoAnalysis(): void {
    unbind?.();
    unbind = null;
}

/** Loads the analyses of the open recordings. Without one, nothing appears. */
export function bindVideoAnalysis(player: PlatePlayer): void {
    unbindVideoAnalysis();
    const cleanups: Array<() => void> = [clearLoadedAnalyses];
    let isBound = true;
    unbind = () => {
        isBound = false;
        for (const cleanup of cleanups) cleanup();
    };
    void loadAnalyses(player.assetIds).then((shown) => {
        if (!isBound || shown.length === 0) return;
        refreshAnalysisPaint();
        const analyses = shown.map((entry) => entry.analysis);
        const channels = new Set<Channel>();
        for (const id of player.assetIds) {
            const channel = loadedAnalysis(id) ? player.cameraOf(id) : null;
            if (channel) channels.add(channel);
        }
        const shownOn = channels.size > 0 ? [...channels] : ALL_CHANNELS;
        cleanups.push(mount(player, shownOn, SCENE));
        if (analyses.some((analysis) => analysis.frames.some(hasMarkings))) {
            cleanups.push(mount(player, shownOn, MARKINGS));
        }
        cleanups.push(offerAnalysisOptions({ contents: contentsOf(analyses) }));
        setAnalysisExportSource({
            analysisOf: (file) => {
                const id = player.assetOf(file);
                const analysis = id ? loadedAnalysis(id)?.analysis : undefined;
                return analysis && hasAnalysisContent(analysis) ? analysis : null;
            },
            paint: analysisPaint,
        });
        cleanups.push(() => setAnalysisExportSource(null));
    });
}

interface CanvasLayer {
    channel: Channel;
    tile: HTMLElement;
    layer: HTMLElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    drawn: string;
    paint: AnalysisPaint | null;
}

/** What one canvas per camera shows. Returns a summary of what was drawn. */
interface Painter {
    kind: AnalysisKind;
    className: string;
    draw(
        ctx: CanvasRenderingContext2D,
        frame: AnalysisFrame,
        place: FramePlacement,
        paint: AnalysisPaint,
        scale: AnalysisScale,
    ): string;
}

const SCENE: Painter = {
    kind: "scene",
    className: "analysis-canvas",
    draw(ctx, frame, place, paint, scale) {
        const rest = withoutMarkings(frame);
        drawAnalysisFrame(ctx, rest, place, paint, scale, coveredLanes(frame, paint));
        return describeFrame(visibleFrame(rest, paint.settings), paint.settings);
    },
};

const MARKINGS: Painter = {
    kind: "markings",
    className: "analysis-canvas markings-canvas",
    draw(ctx, frame, place, paint, scale) {
        drawMarkings(ctx, frame, place, paint, scale);
        return describeMarkings(visibleFrame(frame, paint.settings));
    },
};

function mount(player: PlatePlayer, channels: readonly Channel[], painter: Painter): () => void {
    const layers: CanvasLayer[] = [];
    for (const channel of channels) {
        const tile = channelTileFor(channel);
        const canvas = el("canvas", painter.className);
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;
        const layer = createAnalysisLayer(tile, painter.kind);
        layer.append(canvas);
        layers.push({ channel, tile, layer, canvas, ctx, drawn: "", paint: null });
    }
    const remove = addAnalysisOverlay({
        kind: painter.kind,
        hasContent: () => layers.length > 0,
        draw: () => {
            const paint = analysisPaint();
            for (const entry of layers) drawLayer(entry, player, paint, painter);
        },
        hide: () => {
            for (const entry of layers) clearLayer(entry);
        },
    });
    return () => {
        remove();
        for (const { layer } of layers) layer.remove();
    };
}

function clearLayer(entry: CanvasLayer): void {
    if (entry.drawn === "") return;
    entry.drawn = "";
    entry.paint = null;
    entry.ctx.setTransform(1, 0, 0, 1, 0, 0);
    entry.ctx.clearRect(0, 0, entry.canvas.width, entry.canvas.height);
    delete entry.canvas.dataset.drawn;
}

function drawLayer(entry: CanvasLayer, player: PlatePlayer, paint: AnalysisPaint, painter: Painter): void {
    const playhead = isTileShowing(entry.tile) ? player.playheadOf(entry.channel) : null;
    const timeline = playhead ? loadedAnalysis(playhead.assetId)?.timeline : undefined;
    if (!playhead || !timeline) {
        clearLayer(entry);
        return;
    }
    const clock = playhead.video.currentTime;
    const lag = clock - shownPlateTime(clock, videoPresentedFrame(playhead.video)?.mediaTime);
    const fileSec = Math.max(0, playhead.fileSec - lag);
    const geometry = editorTileGeometry(entry.channel, timeline.width, timeline.height);
    const place = framePlacement(geometry);
    if (!place) {
        clearLayer(entry);
        return;
    }

    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const { tileW, tileH } = geometry;
    const key = [playhead.assetId, fileSec, tileW, tileH, ratio, place.x, place.y, place.scaleX, place.scaleY].join();
    if (key === entry.drawn && paint === entry.paint) return;
    const frame = frameAt(timeline, fileSec);
    if (!frame) {
        clearLayer(entry);
        return;
    }
    entry.drawn = key;
    entry.paint = paint;

    const { canvas, ctx } = entry;
    const width = Math.round(tileW * ratio);
    const height = Math.round(tileH * ratio);
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const isSmall = tileW < SMALL_TILE_PX;
    canvas.dataset.drawn = painter.draw(ctx, frame, place, paint, {
        line: isSmall ? 1.5 : 2,
        font: isSmall ? 0 : 11,
    });
}
