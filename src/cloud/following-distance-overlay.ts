// Shows the estimated distance to the vehicle ahead on the front camera and
// adds the recognized vehicles to the video analysis.

import { t } from "../i18n/index.js";
import { createLogger } from "../log.js";
import { channelTileFor, forEachVideoSlot } from "../ui/dom.js";
import { subscribeExportState } from "../ui/export-state.js";
import { videoPresentedFrame } from "../ui/player-frame-time.js";
import { formatNumber } from "../ui/format.js";
import { state } from "../ui/state.js";
import { api } from "./api.js";
import { editorTileGeometry, isTileShowing } from "./editor-tile-view.js";
import { el, setText } from "./elements.js";
import {
    type DistanceSegment,
    distanceAt,
    readDistanceSegments,
    readVehicleTracks,
    roundedDistance,
    type VehicleTrack,
    vehiclesAt,
} from "./following-distance.js";
import { shownPlateTime } from "./plate-hit.js";
import type { PlatePlayer } from "./plate-player.js";
import { bindAnalysisBoxes } from "./video-analysis.js";
import { analysisSettings } from "./video-analysis-settings.js";
import { hasLoadedAnalysis } from "./video-analysis-store.js";
import "./following-distance.css";

const log = createLogger("following-distance");

const MEDIA_EVENTS = ["timeupdate", "seeked", "loadeddata", "emptied", "play", "pause"];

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
        if (segments.size > 0) cleanups.push(mount(player, segments));
        if (vehicles.size > 0) cleanups.push(mountVehicles(player, vehicles));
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

function mountVehicles(player: PlatePlayer, byAsset: ReadonlyMap<string, VehicleTrack[]>): () => void {
    const tile = channelTileFor("front");
    return bindAnalysisBoxes("vehicles", [
        {
            tile,
            geometry: () => editorTileGeometry("front", 1, 1),
            boxes: () => {
                const playhead = isTileShowing(tile) ? player.playheadOf("front") : null;
                const tracks = playhead ? byAsset.get(playhead.assetId) : undefined;
                if (!playhead || !tracks) return [];
                // The full analysis draws these vehicles itself.
                if (hasLoadedAnalysis(playhead.assetId) || !analysisSettings().showVehicles) return [];
                const clock = playhead.video.currentTime;
                const lag = clock - shownPlateTime(clock, videoPresentedFrame(playhead.video)?.mediaTime);
                return vehiclesAt(tracks, Math.max(0, playhead.fileSec - lag));
            },
        },
    ]);
}

function mount(player: PlatePlayer, byAsset: ReadonlyMap<string, DistanceSegment[]>): () => void {
    const tile = channelTileFor("front");
    const badge = el("div", "following-distance");
    badge.hidden = true;
    const label = el("span", "following-distance__label", t("followingDistance.label"));
    const value = el("span", "following-distance__value");
    const spoken = el("span", "following-distance__spoken");
    label.setAttribute("aria-hidden", "true");
    value.setAttribute("aria-hidden", "true");
    badge.append(label, value, spoken);
    tile.append(badge);

    let shown: number | null = null;
    let isBroken = false;
    const render = (): void => {
        const meters = currentDistance(player, tile, byAsset);
        shown = meters === null ? null : roundedDistance(meters, shown);
        if (badge.hidden !== (shown === null)) badge.hidden = shown === null;
        if (shown === null) return;
        const distance = `${formatNumber(shown)} ${t("units.meter")}`;
        setText(value, t("followingDistance.value", { distance }));
        setText(spoken, t("followingDistance.aria", { distance }));
    };
    const update = (): void => {
        if (isBroken) return;
        try {
            render();
        } catch (err) {
            isBroken = true;
            badge.hidden = true;
            log.warn("following distance stopped", { err: err instanceof Error ? err.message : "error" });
        }
    };

    const cleanups: Array<() => void> = [subscribeExportState(update)];
    // Any camera can drive the clock, and slots swap at clip boundaries.
    forEachVideoSlot((video) => {
        for (const name of MEDIA_EVENTS) {
            video.addEventListener(name, update);
            cleanups.push(() => video.removeEventListener(name, update));
        }
    });
    const observer = new MutationObserver(update);
    observer.observe(tile, { attributes: true, attributeFilter: ["hidden", "class", "data-role"] });
    update();
    return () => {
        observer.disconnect();
        for (const cleanup of cleanups) cleanup();
        badge.remove();
    };
}

function currentDistance(
    player: PlatePlayer,
    tile: HTMLElement,
    byAsset: ReadonlyMap<string, DistanceSegment[]>,
): number | null {
    // The export preview shows what the saved file will contain.
    if (state.exportModeOpen || !isTileShowing(tile) || tile.dataset.role === "thumb") return null;
    const playhead = player.playheadOf("front");
    const segments = playhead ? byAsset.get(playhead.assetId) : undefined;
    return playhead && segments ? distanceAt(segments, playhead.fileSec) : null;
}
