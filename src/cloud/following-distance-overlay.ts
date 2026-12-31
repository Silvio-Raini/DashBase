// Adds what the server found on the front or rear camera to the video analysis:
// the recognized vehicles and the estimated following distance, drawn as a line
// to that vehicle.

import { t } from "../i18n/index.js";
import { createLogger } from "../log.js";
import type { Channel } from "../parsers/types.js";
import { channelTileFor } from "../ui/dom.js";
import { formatNumber } from "../ui/format.js";
import { videoPresentedFrame } from "../ui/player-frame-time.js";
import { api } from "./api.js";
import { editorTileGeometry, isTileShowing } from "./editor-tile-view.js";
import { el, setText } from "./elements.js";
import {
    type DistanceFacing,
    type DistanceReading,
    type DistanceSegment,
    distanceAt,
    distanceLabelAt,
    type Point,
    readDistanceFacing,
    readDistanceSegments,
    readVehicleTracks,
    roundedDistance,
    type VehicleTrack,
    vehiclesAt,
} from "./following-distance.js";
import { type ContainGeometry, shownPlateTime, tileBoxFromFrame } from "./plate-hit.js";
import type { PlatePlayer, PlatePlayhead } from "./plate-player.js";
import { addAnalysisOverlay, bindAnalysisBoxes, createLayerAboveBoxes } from "./video-analysis.js";
import { offerAnalysisOptions } from "./video-analysis-panel.js";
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
    facing: DistanceFacing;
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
    const candidates = assets.filter((asset) => (asset.kind ?? "original") === "original");
    void Promise.all(candidates.map(async (asset) => [asset.id, await load(asset.id)] as const)).then((loaded) => {
        if (!isBound) return;
        const segments = new Map<string, DistanceSegment[]>();
        const vehicles = new Map<string, VehicleTrack[]>();
        const facing = new Map<string, DistanceFacing>();
        for (const [id, analysis] of loaded) {
            if (!analysis) continue;
            facing.set(id, analysis.facing);
            if (analysis.segments.length > 0) segments.set(id, analysis.segments);
            if (analysis.vehicles.length > 0) vehicles.set(id, analysis.vehicles);
        }
        // Follow each measured recording to the tile that shows it. The player
        // may place a file without a channel on the free rear tile.
        const channelsOf = (ids: Iterable<string>) => [
            ...new Set([...ids].map((id): Channel => player.cameraOf(id) ?? "front")),
        ];
        for (const channel of channelsOf(segments.keys())) cleanups.push(mount(player, channel, segments, facing));
        if (vehicles.size > 0) cleanups.push(mountVehicles(player, channelsOf(vehicles.keys()), vehicles));
        if (segments.size + vehicles.size > 0) {
            cleanups.push(offerAnalysisOptions({ hasDistance: segments.size > 0, hasVehicleBoxes: vehicles.size > 0 }));
        }
    });
}

async function load(assetId: string): Promise<Analysis | null> {
    try {
        const body = await api<unknown>(`/api/assets/${encodeURIComponent(assetId)}/following-distance`);
        return {
            segments: readDistanceSegments(body),
            vehicles: readVehicleTracks(body),
            facing: readDistanceFacing(body),
        };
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

function mount(
    player: PlatePlayer,
    channel: Channel,
    byAsset: ReadonlyMap<string, DistanceSegment[]>,
    facingOf: ReadonlyMap<string, DistanceFacing>,
): () => void {
    const tile = channelTileFor(channel);
    const layer = createLayerAboveBoxes(tile, "distance", "following-distance");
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
    let facingShown: DistanceFacing | null = null;
    let isBroken = false;
    const hide = (): void => {
        if (!layer.hidden) layer.hidden = true;
        shown = null;
        facingShown = null;
    };
    const render = (): void => {
        const current = currentDistance(player, channel, tile, byAsset, facingOf);
        const reading = current?.reading ?? null;
        const facing = current?.facing ?? "front";
        const geometry = reading ? editorTileGeometry(channel, 1, 1) : null;
        const from = geometry && pointIn(geometry, 0.5, 1);
        const to = geometry && reading ? pointIn(geometry, reading.x, reading.y) : null;
        if (!reading || !geometry || !from || !to) {
            hide();
            return;
        }
        // Shown before the badge is measured below.
        if (layer.hidden) layer.hidden = false;
        const meters = roundedDistance(reading.meters, shown);
        if (meters !== shown || facing !== facingShown) {
            shown = meters;
            facingShown = facing;
            const distance = `${formatNumber(meters)} ${t("units.meter")}`;
            setText(label, t(facing === "rear" ? "followingDistance.behind" : "followingDistance.label"));
            setText(value, t("followingDistance.value", { distance }));
            setText(
                spoken,
                t(facing === "rear" ? "followingDistance.behindAria" : "followingDistance.aria", { distance }),
            );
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
    const draw = (): void => {
        if (isBroken) return;
        try {
            render();
        } catch (err) {
            isBroken = true;
            hide();
            log.warn("following distance stopped", { err: err instanceof Error ? err.message : "error" });
        }
    };
    const remove = addAnalysisOverlay({ kind: "distance", hasContent: () => true, draw, hide });
    return () => {
        remove();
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
    facingOf: ReadonlyMap<string, DistanceFacing>,
): { reading: DistanceReading; facing: DistanceFacing } | null {
    if (!analysisSettings().showDistance || !isTileShowing(tile) || tile.dataset.role === "thumb") return null;
    const playhead = player.playheadOf(channel);
    const segments = playhead ? byAsset.get(playhead.assetId) : undefined;
    const reading = playhead && segments ? distanceAt(segments, shownSec(playhead)) : null;
    if (!reading || !playhead) return null;
    return { reading, facing: facingOf.get(playhead.assetId) ?? "front" };
}
