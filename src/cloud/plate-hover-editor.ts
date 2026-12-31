import type { Channel } from "../parsers/types.js";
import { ALL_CHANNELS, channelPlayers, channelTileFor } from "../ui/dom.js";
import { videoPresentedFrame } from "../ui/player-frame-time.js";
import { editorTileGeometry, isTileShowing } from "./editor-tile-view.js";
import {
    type ContainGeometry,
    framePixelCssSize,
    framePointFromContain,
    type PlaybackPlateReading,
    shownPlateTime,
} from "./plate-hit.js";
import { bindPlateHover, loadPlateHover, type PlateHoverSource } from "./plate-hover.js";
import { bindPlateOutlines, type PlateOutlineActions, plateMenuOwnsPointer } from "./plate-outlines.js";
import { offerAnalysisOptions } from "./video-analysis-panel.js";

/** Owner actions for one stored reading shown in the player. */
export type EditorPlateActions = (
    assetId: string,
    reading: PlaybackPlateReading & { id: string },
) => PlateOutlineActions | null;

const ASSET_SRC = /\/api\/assets\/([^/?#]+)\/content/;
const EMPTY: PlateHoverSource = { width: null, height: null, readings: [] };

let unbinders: Array<() => void> = [];
let generation = 0;
const cache = new Map<string, PlateHoverSource>();
const pending = new Map<string, Promise<PlateHoverSource>>();
let actionsFor: EditorPlateActions | null = null;

/** Supplies the context menu of outlined plates. Without it the outlines have no menu. */
export function setEditorPlateActions(next: EditorPlateActions | null): void {
    actionsFor = next;
}

/** Starts plate hover and plate outlines on the signed-in editor tiles. */
export function bindEditorPlateHover(): void {
    unbindEditorPlateHover();
    for (const channel of ALL_CHANNELS) {
        const tile = channelTileFor(channel);
        unbinders.push(
            bindPlateHover({
                surface: tile,
                video: () => channelPlayers[channel],
                time: () => shownTime(channelPlayers[channel]),
                load: () => loadChannel(channel),
                mapPointer: (event) => mapEditorPointer(channel, event),
                cssPerFramePx: () => editorCss(channel),
                isSuspended: plateMenuOwnsPointer,
            }),
        );
    }
    unbinders.push(offerAnalysisOptions({ hasPlateOutlines: true }));
    unbinders.push(
        bindPlateOutlines(
            ALL_CHANNELS.map((channel) => {
                const tile = channelTileFor(channel);
                return {
                    tile,
                    video: () => channelPlayers[channel],
                    time: () => shownTime(channelPlayers[channel]),
                    load: () => loadChannel(channel),
                    source: () => currentSource(channelPlayers[channel]),
                    geometry: () => editorGeom(channel, channelPlayers[channel]),
                    isShown: () => isTileShowing(tile),
                    actions: (reading: PlaybackPlateReading) => {
                        const assetId = assetIdOf(channelPlayers[channel]);
                        const { id } = reading;
                        if (!assetId || typeof id !== "string" || !id) return null;
                        return actionsFor?.(assetId, { ...reading, id }) ?? null;
                    },
                };
            }),
        ),
    );
}

export function unbindEditorPlateHover(): void {
    generation += 1;
    for (const unbind of unbinders) unbind();
    unbinders = [];
    cache.clear();
    pending.clear();
}

/** Reloads stored readings after the owner corrects or adds a plate. */
export function refreshEditorPlateHover(): void {
    if (unbinders.length === 0) {
        cache.clear();
        pending.clear();
        return;
    }
    bindEditorPlateHover();
}

async function loadChannel(channel: Channel): Promise<PlateHoverSource> {
    const id = assetIdOf(channelPlayers[channel]);
    if (!id) return EMPTY;
    const hit = cache.get(id);
    if (hit) return hit;
    const inflight = pending.get(id) ?? loadPlateHover(`/api/assets/${encodeURIComponent(id)}/plates`);
    pending.set(id, inflight);
    const started = generation;
    try {
        const source = await inflight;
        if (started === generation) cache.set(id, source);
        return source;
    } finally {
        if (started === generation) pending.delete(id);
    }
}

function shownTime(video: HTMLVideoElement): number {
    return shownPlateTime(video.currentTime, videoPresentedFrame(video)?.mediaTime);
}

function assetIdOf(video: HTMLVideoElement): string | null {
    // currentSrc still names the previous recording right after a src change.
    const src = video.getAttribute("src") || video.currentSrc || "";
    const match = ASSET_SRC.exec(src);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function mapEditorPointer(channel: Channel, event: PointerEvent) {
    const video = channelPlayers[channel];
    return framePointFromContain({
        ...editorGeom(channel, video),
        localX: event.clientX - channelTileFor(channel).getBoundingClientRect().left,
        localY: event.clientY - channelTileFor(channel).getBoundingClientRect().top,
    });
}

function editorCss(channel: Channel): number {
    return framePixelCssSize(editorGeom(channel, channelPlayers[channel]));
}

function editorGeom(channel: Channel, video: HTMLVideoElement): ContainGeometry {
    const source = currentSource(video);
    return editorTileGeometry(channel, source.width, source.height);
}

function currentSource(video: HTMLVideoElement): PlateHoverSource {
    const id = assetIdOf(video);
    if (!id) return EMPTY;
    return cache.get(id) ?? EMPTY;
}
