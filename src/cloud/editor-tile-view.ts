// Where the picture of an editor camera lies in its tile.

import type { Channel } from "../parsers/types.js";
import { cameraFlipForChannel } from "../ui/camera-flip-pref.js";
import { channelPlayers, channelTileFor } from "../ui/dom.js";
import { state } from "../ui/state.js";
import type { ContainGeometry } from "./plate-hit.js";

/** Maps a frame of `frameW` by `frameH` onto the tile, with the current zoom and flip. */
export function editorTileGeometry(channel: Channel, frameW?: number | null, frameH?: number | null): ContainGeometry {
    const tile = channelTileFor(channel);
    const video = channelPlayers[channel];
    const zoom = state.videoZoom.channel === channel ? state.videoZoom : { scale: 1, offsetX: 0, offsetY: 0 };
    const flip = cameraFlipForChannel(channel);
    return {
        tileW: tile.clientWidth,
        tileH: tile.clientHeight,
        videoW: video.videoWidth,
        videoH: video.videoHeight,
        frameW: frameW && frameW > 0 ? frameW : video.videoWidth,
        frameH: frameH && frameH > 0 ? frameH : video.videoHeight,
        zoomScale: zoom.scale,
        zoomOffsetX: zoom.offsetX,
        zoomOffsetY: zoom.offsetY,
        flipHorizontal: flip.horizontal,
        flipVertical: flip.vertical,
    };
}

export function isTileShowing(tile: HTMLElement): boolean {
    return !tile.hidden && !tile.classList.contains("tile-unplayable") && !tile.classList.contains("tile-absent");
}
