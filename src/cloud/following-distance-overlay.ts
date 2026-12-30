// Shows the estimated distance to the vehicle ahead on the front camera.

import { t } from "../i18n/index.js";
import { createLogger } from "../log.js";
import { channelTileFor, forEachVideoSlot } from "../ui/dom.js";
import { subscribeExportState } from "../ui/export-state.js";
import { formatNumber } from "../ui/format.js";
import { state } from "../ui/state.js";
import { api } from "./api.js";
import { el, setText } from "./elements.js";
import { type DistanceSegment, distanceAt, readDistanceSegments, roundedDistance } from "./following-distance.js";
import type { PlatePlayer } from "./plate-player.js";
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
        const byAsset = new Map(loaded.filter(([, segments]) => segments.length > 0));
        if (isBound && byAsset.size > 0) cleanups.push(mount(player, byAsset));
    });
}

async function load(assetId: string): Promise<DistanceSegment[]> {
    try {
        return readDistanceSegments(
            await api<unknown>(`/api/assets/${encodeURIComponent(assetId)}/following-distance`),
        );
    } catch (err) {
        // Playback stays usable without the estimate.
        log.warn("following distance unavailable", { err: err instanceof Error ? err.message : "error" });
        return [];
    }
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
    if (state.exportModeOpen || tile.hidden || tile.dataset.role === "thumb") return null;
    if (tile.classList.contains("tile-unplayable") || tile.classList.contains("tile-absent")) return null;
    const playhead = player.playheadOf("front");
    const segments = playhead ? byAsset.get(playhead.assetId) : undefined;
    return playhead && segments ? distanceAt(segments, playhead.fileSec) : null;
}
