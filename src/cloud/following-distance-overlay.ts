// Shows the estimated distance to the vehicle ahead on the front camera, as a
// line to that vehicle, and adds the recognized vehicles to the video analysis.

import { t } from "../i18n/index.js";
import { createLogger } from "../log.js";
import type { Channel } from "../parsers/types.js";
import { channelTileFor } from "../ui/dom.js";
import { subscribeExportState } from "../ui/export-state.js";
import { formatNumber } from "../ui/format.js";
import { videoPresentedFrame } from "../ui/player-frame-time.js";
import { state } from "../ui/state.js";
import { api } from "./api.js";
import { editorTileGeometry, isTileShowing } from "./editor-tile-view.js";
import { el, setText } from "./elements.js";
import {
    type DistanceReading,
    type DistanceSegment,
    distanceAt,
    distanceLabelAt,
    type Point,
    readDistanceSegments,
    readVehicleTracks,
    roundedDistance,
    type VehicleTrack,
    vehiclesAt,
} from "./following-distance.js";
import { type ContainGeometry, shownPlateTime, tileBoxFromFrame } from "./plate-hit.js";
import type { PlatePlayer, PlatePlayhead } from "./plate-player.js";
import { bindAnalysisBoxes, createLayerAboveBoxes } from "./video-analysis.js";
import { analysisSettings } from "./video-analysis-settings.js";
import { hasLoadedAnalysis } from "./video-analysis-store.js";
import "./following-distance.css";

const log = createLogger("following-distance");

const SVG_NS = "http://www.w3.org/2000/svg";
/** Half length of the bar that ends the line at the vehicle, in CSS pixels. */
const END_BAR = 8;

interface MeasuredAsset {
    id: string;
    kind?: string;
    channel?: string | null;
}

let unbind: (() => void) | null = null;

export function unbindFollowingDistance(): void {
    unbind?.();
    unbind = null;
}

interface Analysis {
    segments: DistanceSegment[];
    vehicles: VehicleTrack[];
}

/** Loads the estimates of the open recordings. Without one, nothing appears. */
export function bindFollowingDistance(player: PlatePlayer, assets: readonly MeasuredAsset[]): void {
    unbindFollowingDistance();
    const cleanups: Array<() => void> = [];
    let isBound = true;
    unbind = () => {
        isBound = false;
        for (const cleanup of cleanups) cleanup();
    };
    const candidates = assets.filter(
        (asset) => (asset.kind ?? "original") === "original" && (asset.channel ?? "front") === "front",
    );
    void Promise.all(candidates.map(async (asset) => [asset.id, await load(asset.id)] as const)).then((loaded) => {
        if (!isBound) return;
        const segments = new Map<string, DistanceSegment[]>();
        const vehicles = new Map<string, VehicleTrack[]>();
        for (const [id, analysis] of loaded) {
            if (analysis && analysis.segments.length > 0) segments.set(id, analysis.segments);
            if (analysis && analysis.vehicles.length > 0) vehicles.set(id, analysis.vehicles);
        }
        // The server measures front cameras only; follow them to the tile that shows them.
        const channelsOf = (ids: Iterable<string>) => [
            ...new Set([...ids].map((id): Channel => player.cameraOf(id) ?? "front")),
        ];
        for (const channel of channelsOf(segments.keys())) cleanups.push(mount(player, channel, segments));
        if (vehicles.size > 0) cleanups.push(mountVehicles(player, channelsOf(vehicles.keys()), vehicles));
    });
}

async function load(assetId: string): Promise<Analysis | null> {
    try {
        const body = await api<unknown>(`/api/assets/${encodeURIComponent(assetId)}/following-distance`);
        return { segments: readDistanceSegments(body), vehicles: readVehicleTracks(body) };
    } catch (err) {
        // Playback stays usable without the estimate.
        log.warn("following distance unavailable", { err: err instanceof Error ? err.message : "error" });
        return null;
    }
}

/** File time of the frame on screen. */
function shownSec({ video, fileSec }: PlatePlayhead): number {
    const clock = video.currentTime;
    return Math.max(0, fileSec - (clock - shownPlateTime(clock, videoPresentedFrame(video)?.mediaTime)));
}

function mountVehicles(
    player: PlatePlayer,
    channels: readonly Channel[],
    byAsset: ReadonlyMap<string, VehicleTrack[]>,
): () => void {
    return bindAnalysisBoxes(
        "vehicles",
        channels.map((channel) => {
            const tile = channelTileFor(channel);
            return {
                tile,
                geometry: () => editorTileGeometry(channel, 1, 1),
                boxes: () => {
                    const playhead = isTileShowing(tile) ? player.playheadOf(channel) : null;
                    const tracks = playhead ? byAsset.get(playhead.assetId) : undefined;
                    if (!playhead || !tracks) return [];
                    // The full analysis draws these vehicles itself.
                    if (hasLoadedAnalysis(playhead.assetId) || !analysisSettings().showVehicles) return [];
                    return vehiclesAt(tracks, shownSec(playhead));
                },
            };
        }),
    );
}

function mount(player: PlatePlayer, channel: Channel, byAsset: ReadonlyMap<string, DistanceSegment[]>): () => void {
    const tile = channelTileFor(channel);
    const layer = createLayerAboveBoxes(tile, "vehicles", "following-distance");
    layer.hidden = true;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "following-distance__lines");
    svg.setAttribute("aria-hidden", "true");
    const strokes = ["halo", "line"].map((name) => {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("class", `following-distance__${name}`);
        svg.append(path);
        return path;
    });
    const badge = el("div", "following-distance__badge");
    const label = el("span", "following-distance__label", t("followingDistance.label"));
    const value = el("span", "following-distance__value");
    const spoken = el("span", "following-distance__spoken");
    label.setAttribute("aria-hidden", "true");
    value.setAttribute("aria-hidden", "true");
    badge.append(label, value, spoken);
    layer.append(svg, badge);

    let shown: number | null = null;
    let drawn = "";
    let frame = 0;
    let isBroken = false;
    const render = (): void => {
        const reading = currentDistance(player, channel, tile, byAsset);
        const geometry = reading ? editorTileGeometry(channel, 1, 1) : null;
        const from = geometry && pointIn(geometry, 0.5, 1);
        const to = geometry && reading ? pointIn(geometry, reading.x, reading.y) : null;
        const isHidden = !reading || !geometry || !from || !to;
        if (layer.hidden !== isHidden) layer.hidden = isHidden;
        if (isHidden) {
            shown = null;
            return;
        }
        const meters = roundedDistance(reading.meters, shown);
        if (meters !== shown) {
            shown = meters;
            const distance = `${formatNumber(meters)} ${t("units.meter")}`;
            setText(value, t("followingDistance.value", { distance }));
            setText(spoken, t("followingDistance.aria", { distance }));
        }
        const path = linePath(from, to);
        const key = `${path}|${shown}|${geometry.tileW}x${geometry.tileH}`;
        if (key === drawn) return;
        drawn = key;
        for (const stroke of strokes) stroke.setAttribute("d", path);
        const size = { w: badge.offsetWidth, h: badge.offsetHeight };
        const at = distanceLabelAt(from, to, size, { w: geometry.tileW, h: geometry.tileH });
        badge.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
    };
    const update = (): void => {
        if (isBroken) return;
        try {
            render();
        } catch (err) {
            isBroken = true;
            layer.hidden = true;
            cancelAnimationFrame(frame);
            log.warn("following distance stopped", { err: err instanceof Error ? err.message : "error" });
        }
    };
    // Zoom, pan, layout and playback time change through many paths; one
    // check per frame keeps the line on the vehicle.
    const tick = (): void => {
        frame = requestAnimationFrame(tick);
        update();
    };
    const stopExport = subscribeExportState(update);
    tick();
    return () => {
        cancelAnimationFrame(frame);
        stopExport();
        layer.remove();
    };
}

function pointIn(geometry: ContainGeometry, x: number, y: number): Point | null {
    return tileBoxFromFrame(geometry, { x, y, w: 0, h: 0 });
}

function linePath(from: Point, to: Point): string {
    const at = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;
    return `M${at(from.x, from.y)}L${at(to.x, to.y)}M${at(to.x - END_BAR, to.y)}L${at(to.x + END_BAR, to.y)}`;
}

function currentDistance(
    player: PlatePlayer,
    channel: Channel,
    tile: HTMLElement,
    byAsset: ReadonlyMap<string, DistanceSegment[]>,
): DistanceReading | null {
    // The export preview shows what the saved file will contain.
    if (state.exportModeOpen || !isTileShowing(tile) || tile.dataset.role === "thumb") return null;
    const playhead = player.playheadOf(channel);
    const segments = playhead ? byAsset.get(playhead.assetId) : undefined;
    return playhead && segments ? distanceAt(segments, shownSec(playhead)) : null;
}
