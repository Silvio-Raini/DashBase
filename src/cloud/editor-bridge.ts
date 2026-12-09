import { applyRegroup } from "../ui/apply-regroup.js";
import { setCloudApprove, setCloudApproveBlocked, setCloudSaveSuppressed } from "../ui/cloud-approve.js";
import { openCloudTrip } from "../ui/cloud-trip-open.js";
import { dom } from "../ui/dom.js";
import { notifyExportStateChanged } from "../ui/export-state.js";
import { ingestFiles } from "../ui/ingest.js";
import { pausePlayback } from "../ui/playback-pause.js";
import { activeTrip, state } from "../ui/state.js";
import { hideTripPreparation, showTripPreparation, updateTripPreparationProgress } from "../ui/trip-preparation.js";
import type { Channel } from "../parsers/types.js";
import { isRemoteSource, remoteSourceUrl, sourceByteSize } from "../remote-source.js";
import { activeBlurRegions } from "../ui/blur-regions-state.js";
import { tripAllCandidates, type VideoCandidate } from "../trips.js";
import type { I18nKey } from "../i18n/keys.js";
import { createLogger } from "../log.js";
import { ApiError, api } from "./api.js";
import { cloudBlurBoxes } from "./cloud-blur.js";
import { applyCloudEvents } from "./cloud-events.js";
import { clipTripEvents, clipTripGpsPoints, hydrateCloudGps } from "./cloud-gps.js";
import { applyCloudPosters, buildCloudSession, canStreamCloudSession, cloudStreamUrl } from "./cloud-session.js";
import { applyCloudMarkers, bindCloudMarkerSync, clearCloudMarkerSync, serializeTripMarkers } from "./cloud-markers.js";
import { downloadCloudAsset } from "./cloud-opfs.js";
import { ct } from "./copy.js";
import { setDashbaseExportSink } from "./export-sink.js";
import { hideLibraryDetailRail, showLibraryDetailRail } from "./library-detail-rail.js";
import { hidePendingRail, showPendingRail as paintPendingRail } from "./pending-rail.js";
import { uploadFile } from "./upload.js";

interface AssetMeta {
    id: string;
    filename: string;
    contentType: string;
    byteSize: number;
    status: string;
    error?: string | null;
    kind?: string;
    reviewStatus?: string;
    description?: string;
    hasGps?: boolean;
    parentAssetId?: string | null;
    durationSec?: number | null;
    width?: number | null;
    height?: number | null;
    recordedAt?: string | null;
    channel?: string | null;
    hasPoster?: boolean;
    hasPlayback?: boolean;
    overlay?: {
        trimStartSec?: number;
        trimEndSec?: number | null;
        markers?: { offsetSec?: number; text?: string }[];
        events?: { offsetSec: number; kind: "brake"; severity: number }[];
    };
}

const NAV: { hash: string; key: "dashboard" | "library" | "collections" | "pending" | "map" }[] = [
    { hash: "#/dashboard", key: "dashboard" },
    { hash: "#/library", key: "library" },
    { hash: "#/playlists", key: "collections" },
    { hash: "#/pending", key: "pending" },
    { hash: "#/map", key: "map" },
];

const log = createLogger("cloud-editor");

let bar: HTMLElement | null = null;
let statusNode: HTMLElement | null = null;
let openedKey = "";
let openedFile: { name: string; size: number } | null = null;
let sinkReady = false;
/** Bumped when the cloud editor is covered so a late open cannot resume audio. */
let editorSession = 0;

export function hideCloudEditorChrome(): void {
    suspendCloudEditor();
    bar?.remove();
    statusNode?.remove();
    bar = null;
    statusNode = null;
    openedKey = "";
    openedFile = null;
    setCloudApprove(null);
    setCloudApproveBlocked(false);
    setCloudSaveSuppressed(false);
    clearCloudMarkerSync();
    hidePendingRail();
    hideLibraryDetailRail();
    notifyExportStateChanged();
}

export { hideLibraryDetailRail, showLibraryDetailRail };

/** Stops playback when the cloud editor is covered by Mediathek or another page. */
export function suspendCloudEditor(): void {
    editorSession += 1;
    silenceEditorVideos();
}

/**
 * Drops the open cloud recording so Mediathek and Ausstehend cannot keep each
 * other's player running when the hash moves between those surfaces.
 */
export function resetCloudEditor(): void {
    editorSession += 1;
    openedKey = "";
    openedFile = null;
    setCloudApprove(null);
    setCloudApproveBlocked(false);
    setCloudSaveSuppressed(false);
    silenceEditorVideos();
    hideTripPreparation();
    clearCloudMarkerSync();
    applyRegroup([]);
    void import("../ui/export-state.js").then(({ closeExportMode }) => closeExportMode());
    notifyExportStateChanged();
}

function silenceEditorVideos(): void {
    pausePlayback();
    for (const video of document.querySelectorAll("video")) {
        if (!video.paused) video.pause();
    }
}

/** Lists pending recordings in the editor sidebar. Returns the recording to open. */
export function showPendingRail(preferred: string | null): Promise<string | null> {
    return paintPendingRail(preferred, {
        onDescribed: (id, description) => {
            if (openedKey !== id) return;
            setCloudApproveBlocked(description.trim().length === 0);
            notifyExportStateChanged();
        },
        onRemoved: (id) => {
            // Cloud delete does not revoke the local blob; stop and drop it so
            // playback cannot continue for a recording that is already gone.
            if (openedKey !== id && !openedKey.split(",").includes(id)) return;
            resetCloudEditor();
        },
    });
}

export { hidePendingRail };

/** Mounts the editor header links and marks the open page. */
export function syncProductNav(activePath: string): void {
    const status = ensureBar();
    const current = activePath.split("?")[0] ?? "";
    if (current !== "/pending" && current !== "/library") status.textContent = "";
    if (!bar) return;
    for (const link of bar.querySelectorAll("a")) {
        const path = (link.getAttribute("href") ?? "").replace(/^#/, "").split("?")[0] ?? "";
        if (path === current) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    }
}

export async function activateCloudEditor(assetIds: string[]): Promise<void> {
    const session = ++editorSession;
    const stillOpen = (): boolean => session === editorSession;
    const status = ensureBar();
    if (!sinkReady) {
        sinkReady = true;
        setDashbaseExportSink(async (blob, filename) => {
            const live = statusNode;
            if (!live) return;
            live.textContent = ct("uploading");
            const file = new File([blob], filename, { type: blob.type || "video/mp4" });
            await uploadFile(file, "export", (ratio) => {
                live.textContent = `${ct("uploading")} ${Math.round(ratio * 100)}%`;
            });
            live.textContent = ct("projectSaved");
        });
    }
    const expanded = await expandChannelAssets(assetIds);
    if (!stillOpen()) return;
    const key = expanded.join(",");
    if (!key) return;
    if (key === openedKey) {
        try {
            const live = await api<{ asset: AssetMeta }>(`/api/assets/${expanded[0]}`);
            if (stillOpen()) {
                bindApprove(live.asset, status);
                bindCloudMarkerSync(live.asset.id, live.asset.overlay);
            }
        } catch {
            // Keep the previous approve binding if the refresh fails.
        }
        await showOpenedTrip();
        if (!stillOpen()) silenceEditorVideos();
        return;
    }
    // Cover the empty "pick a recording" card while OPFS download / ingest runs.
    const prepToken = showTripPreparation(
        100,
        () => {
            editorSession += 1;
            openedKey = "";
            openedFile = null;
            silenceEditorVideos();
            applyRegroup([]);
        },
        "percent",
    );
    if (dom.tripPreparationTitle) dom.tripPreparationTitle.textContent = ct("cloudOpen");
    try {
        const first = await api<{ asset: AssetMeta }>(`/api/assets/${expanded[0]}`);
        if (!stillOpen()) return;
        bindApprove(first.asset, status);
        await openAssets(expanded, status, prepToken);
        if (!stillOpen()) {
            silenceEditorVideos();
            applyRegroup([]);
            return;
        }
        bindCloudMarkerSync(first.asset.id, first.asset.overlay);
        applyCloudMarkers(first.asset.overlay);
        applyCloudEvents(first.asset.overlay, activeTrip());
        const liveTrip = activeTrip();
        if (liveTrip && liveTrip.events.length > 0) {
            const { rebuildChartFromTrip } = await import("../ui/chart.js");
            const { refreshMap } = await import("../ui/map.js");
            rebuildChartFromTrip(liveTrip);
            refreshMap(liveTrip);
        }
        openedKey = key;
        notifyExportStateChanged();
    } catch (err: unknown) {
        if (!stillOpen()) return;
        openedKey = "";
        status.textContent = err instanceof Error ? err.message : ct("error");
    } finally {
        hideTripPreparation(prepToken);
    }
}

/** Pulls front/rear/interior siblings so one open shows the full multichannel trip. */
async function expandChannelAssets(assetIds: string[]): Promise<string[]> {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of assetIds) {
        try {
            const group = await api<{ assets: { id: string }[] }>(`/api/assets/${id}/channels`);
            for (const asset of group.assets) {
                if (seen.has(asset.id)) continue;
                seen.add(asset.id);
                out.push(asset.id);
            }
        } catch {
            if (seen.has(id)) continue;
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

function bindApprove(asset: AssetMeta, status: HTMLElement): void {
    const pending = asset.reviewStatus === "pending" && asset.kind === "original" && asset.status === "ready";
    if (!pending) {
        setCloudApprove(null);
        setCloudApproveBlocked(false);
        setCloudSaveSuppressed(asset.reviewStatus === "approved");
        return;
    }
    const missing = !(asset.description ?? "").trim();
    setCloudSaveSuppressed(false);
    setCloudApproveBlocked(missing);
    if (!missing) status.textContent = "";
    setCloudApprove(async (range) => {
        const trip = activeTrip();
        const markers = trip ? serializeTripMarkers(trip) : [];
        status.textContent = ct("approve");
        try {
            // Fresh description: Freischalten may run right after the describe dialog.
            const live = await api<{ asset: AssetMeta }>(`/api/assets/${asset.id}`);
            const description = (live.asset.description ?? asset.description ?? "").trim();
            if (!description) {
                setCloudApproveBlocked(true);
                status.textContent = ct("descriptionRequired");
                throw new Error(ct("descriptionRequired"));
            }
            // Trimmed stream-copies drop embedded GPS; send the trip track so
            // the library export keeps the route the reviewer already saw.
            const endSec = range.endSec ?? trip?.durationSec ?? null;
            const points = trip ? clipTripGpsPoints(trip, range.startSec, endSec) : [];
            const events = trip ? clipTripEvents(trip, range.startSec, endSec) : [];
            // The server cuts every camera of the capture; each gets its own zones.
            const blurByChannel: Partial<Record<Channel, unknown[]>> = {};
            if (trip) {
                const regions = activeBlurRegions();
                for (const channel of new Set(regions.map((region) => region.channel))) {
                    blurByChannel[channel] = cloudBlurBoxes(
                        regions,
                        channel,
                        range.startSec,
                        endSec ?? trip.durationSec,
                    );
                }
            }
            await api(`/api/assets/${asset.id}/approve`, {
                method: "POST",
                body: JSON.stringify({
                    description,
                    startSec: range.startSec,
                    endSec,
                    overlay: { trimStartSec: range.startSec, trimEndSec: endSec, markers, events },
                    points,
                    blurByChannel,
                }),
            });
        } catch (err: unknown) {
            const messageKey = approveErrorKey(err);
            log.warn("approve failed", {
                status: err instanceof ApiError ? err.status : null,
                code: err instanceof ApiError ? err.code : err instanceof Error ? err.message : "error",
            });
            status.textContent = "";
            const { notify } = await import("../ui/notifications.js");
            notify({ severity: "error", messageKey });
            if (messageKey === "export.approve.error.alreadyApproved") {
                setCloudApprove(null);
                location.hash = "/library";
            }
            return;
        }
        setCloudApprove(null);
        setCloudApproveBlocked(false);
        location.hash = "/library";
    });
}

/**
 * A request cut off by a deploy or a busy proxy may still have approved the
 * clip on the server; a retry then reports already_approved.
 */
function approveErrorKey(err: unknown): I18nKey {
    if (err instanceof ApiError) {
        if (err.code === "already_approved") return "export.approve.error.alreadyApproved";
        if (err.code === "invalid_range") return "export.approve.error.tooShort";
        if (err.code === "description_required") return "export.approve.error.description";
        if (err.code === "api_unreachable" || err.status >= 500) return "export.approve.error.unreachable";
        return "export.approve.error.generic";
    }
    if (err instanceof Error && err.message === ct("descriptionRequired")) return "export.approve.error.description";
    return "export.approve.error.generic";
}
function ensureBar(): HTMLElement {
    if (bar && statusNode) return statusNode;
    const node = document.createElement("nav");
    node.className = "dashbase-topnav";
    node.setAttribute("aria-label", "DashBase");
    for (const item of NAV) {
        const link = document.createElement("a");
        link.href = item.hash;
        link.textContent = ct(item.key);
        node.append(link);
    }
    const status = document.createElement("span");
    status.className = "dashbase-topnav-status";
    const topbar = document.querySelector(".topbar");
    const mark = topbar?.querySelector(".dc-mark");
    if (topbar && mark) mark.after(node);
    else document.body.prepend(node);
    topbar?.querySelector(".topbar-spacer")?.before(status);
    bar = node;
    statusNode = status;
    return status;
}

async function openAssets(ids: string[], status: HTMLElement, prepToken: number): Promise<void> {
    status.textContent = ct("cloudOpen");
    updateTripPreparationProgress(0, 100, prepToken);
    const assets: AssetMeta[] = [];
    for (const id of ids) {
        const meta = await api<{ asset: AssetMeta }>(`/api/assets/${id}`);
        if (meta.asset.status === "failed") {
            throw new Error(meta.asset.error?.trim() || ct("assetFailed"));
        }
        if (meta.asset.status !== "ready") throw new Error(ct("assetNotReady"));
        assets.push(meta.asset);
    }
    const first = assets[0];
    if (first) openedFile = { name: first.filename, size: first.byteSize };
    if (canStreamCloudSession(assets) && (await openStreamed(assets, prepToken))) {
        status.textContent = "";
        await rememberProject(ids);
        return;
    }
    await openDownloaded(assets, status, prepToken);
    status.textContent = "";
    await rememberProject(ids);
}

/**
 * Streams the recordings by HTTP Range with server GPS and posters. Returns
 * false when the browser cannot play the stream, so the caller can fall back
 * to the downloaded copy (and its client-side remux).
 */
async function openStreamed(assets: AssetMeta[], prepToken: number): Promise<boolean> {
    const urls = new Set(assets.map(cloudStreamUrl));
    // A playback copy that finished since the last open replaces the original stream.
    const loaded = candidatesForAssets(assets).filter((candidate) => {
        const url = remoteSourceUrl(candidate.file);
        return url === null || urls.has(url);
    });
    const candidates = loaded.length === assets.length ? loaded : await buildCloudSession(assets);
    updateTripPreparationProgress(90, 100, prepToken);
    if (state.trips.length > 0 && loaded.length !== assets.length) applyRegroup([]);
    applyRegroup(candidates);
    applyCloudPosters(state.trips, assets);
    updateTripPreparationProgress(100, 100, prepToken);
    await showOpenedTrip();
    if (await remotePlaybackWorks()) return true;
    resetOpenedTrip();
    return false;
}

function resetOpenedTrip(): void {
    silenceEditorVideos();
    applyRegroup([]);
    state.active = null;
}

/** Waits for the main player to decode the stream or report an unsupported source. */
function remotePlaybackWorks(): Promise<boolean> {
    const video = dom.player;
    if (!video.currentSrc.includes("/api/assets/")) return Promise.resolve(true);
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve(true);
    if (video.error) return Promise.resolve(false);
    return new Promise((resolve) => {
        const done = (ok: boolean): void => {
            clearTimeout(timer);
            video.removeEventListener("loadedmetadata", onReady);
            video.removeEventListener("error", onError);
            resolve(ok);
        };
        const onReady = (): void => done(true);
        const onError = (): void => {
            const code = video.error?.code;
            done(code !== MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED && code !== MediaError.MEDIA_ERR_DECODE);
        };
        // A slow network is not a codec failure; keep the stream after the wait.
        const timer = setTimeout(() => done(true), 20_000);
        video.addEventListener("loadedmetadata", onReady);
        video.addEventListener("error", onError);
    });
}

async function openDownloaded(assets: AssetMeta[], status: HTMLElement, prepToken: number): Promise<void> {
    const loaded = candidatesForAssets(assets).filter((candidate) => !isRemoteSource(candidate.file));
    const loadedCount = state.trips.reduce((count, trip) => count + tripAllCandidates(trip).length, 0);
    if (loaded.length === assets.length && loadedCount === loaded.length) {
        // This recording is already the whole session.
        updateTripPreparationProgress(100, 100, prepToken);
    } else if (loaded.length === assets.length) {
        // Drop trips from other local files so the map cannot count them.
        applyRegroup(loaded);
        updateTripPreparationProgress(100, 100, prepToken);
    } else {
        if (state.trips.length > 0) applyRegroup([]);
        const files: { file: File; relativePath: string }[] = [];
        const total = Math.max(1, assets.length);
        for (let index = 0; index < assets.length; index += 1) {
            const asset = assets[index]!;
            const file = await downloadCloudAsset(asset, (ratio) => {
                const pct = Math.round(((index + ratio) / total) * 100);
                status.textContent = `${ct("cloudOpen")} ${asset.filename} ${Math.round(ratio * 100)}%`;
                updateTripPreparationProgress(pct, 100, prepToken);
            });
            files.push({ file, relativePath: asset.filename });
        }
        updateTripPreparationProgress(96, 100, prepToken);
        await ingestFiles(files);
        updateTripPreparationProgress(100, 100, prepToken);
    }
    await hydrateCloudGps(assets);
    await showOpenedTrip();
}

function candidatesForAssets(assets: AssetMeta[]): VideoCandidate[] {
    const need = new Map<string, number>();
    for (const asset of assets) {
        const key = fileKey(asset.filename, asset.byteSize);
        need.set(key, (need.get(key) ?? 0) + 1);
    }
    const found: VideoCandidate[] = [];
    for (const trip of state.trips) {
        for (const candidate of tripAllCandidates(trip)) {
            const key = fileKey(candidate.file.name, sourceByteSize(candidate.file));
            const left = need.get(key) ?? 0;
            if (left <= 0) continue;
            need.set(key, left - 1);
            found.push(candidate);
        }
    }
    for (const left of need.values()) if (left > 0) return [];
    return found;
}

function tripIndexFor(name: string, size: number): number {
    const key = fileKey(name, size);
    return state.trips.findIndex((trip) =>
        tripAllCandidates(trip).some(
            (candidate) => fileKey(candidate.file.name, sourceByteSize(candidate.file)) === key,
        ),
    );
}

function fileKey(name: string, size: number): string {
    return `${name}|${size}`;
}

async function showOpenedTrip(): Promise<void> {
    if (!openedFile || state.active !== null) return;
    const tripIdx = tripIndexFor(openedFile.name, openedFile.size);
    if (tripIdx < 0) return;
    await openCloudTrip(tripIdx);
}

async function rememberProject(assetIds: string[]): Promise<void> {
    const key = [...assetIds].sort().join(",");
    const existing = await api<{ projects: { assetIds: string[] }[] }>("/api/projects");
    const already = existing.projects.some((project) => [...project.assetIds].sort().join(",") === key);
    if (already) return;
    await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({
            title: "Editor",
            assetIds,
            state: { source: "editor-open", at: new Date().toISOString() },
        }),
    });
}
