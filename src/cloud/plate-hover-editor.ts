import type { Channel } from "../parsers/types.js";
import { cameraFlipForChannel } from "../ui/camera-flip-pref.js";
import { ALL_CHANNELS, channelPlayers, channelTileFor } from "../ui/dom.js";
import { videoPresentedFrame } from "../ui/player-frame-time.js";
import { state } from "../ui/state.js";
import {
    type ContainGeometry,
    framePixelCssSize,
    framePointFromContain,
    type PlaybackPlateReading,
    shownPlateTime,
} from "./plate-hit.js";
import { bindPlateHover, loadPlateHover, type PlateHoverSource } from "./plate-hover.js";
import { bindPlateOutlines, type PlateOutlineActions, plateMenuOwnsPointer } from "./plate-outlines.js";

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

/** Starts plate hover and the plate outline toggle on the signed-in editor tiles. */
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
                    isShown: () =>
                        !tile.hidden &&
                        !tile.classList.contains("tile-unplayable") &&
                        !tile.classList.contains("tile-absent"),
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
    const tile = channelTileFor(channel);
    const source = currentSource(video);
    const zoom = state.videoZoom.channel === channel ? state.videoZoom : { scale: 1, offsetX: 0, offsetY: 0 };
    const flip = cameraFlipForChannel(channel);
    return {
        tileW: tile.clientWidth,
        tileH: tile.clientHeight,
        videoW: video.videoWidth,
        videoH: video.videoHeight,
        frameW: source.width && source.width > 0 ? source.width : video.videoWidth,
        frameH: source.height && source.height > 0 ? source.height : video.videoHeight,
        zoomScale: zoom.scale,
        zoomOffsetX: zoom.offsetX,
        zoomOffsetY: zoom.offsetY,
        flipHorizontal: flip.horizontal,
        flipVertical: flip.vertical,
    };
}

function currentSource(video: HTMLVideoElement): PlateHoverSource {
    const id = assetIdOf(video);
    if (!id) return EMPTY;
    return cache.get(id) ?? EMPTY;
}
