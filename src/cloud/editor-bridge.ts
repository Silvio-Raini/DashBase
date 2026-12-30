import { applyRegroup } from "../ui/apply-regroup.js";
import {
    type CloudApproveRequest,
    cloudDownloadIntent,
    setCloudApprove,
    setCloudDownload,
    setCloudDownloadIntent,
    setCloudPlaybackWindow,
} from "../ui/cloud-approve.js";
import { openCloudTrip, seekCloudTrip } from "../ui/cloud-trip-open.js";
import { setCloudPosterSaver } from "../ui/cloud-poster.js";
import { activePlayer, channelPlayers, dom, forEachVideoSlot } from "../ui/dom.js";
import {
    exportPanelState,
    notifyExportStateChanged,
    openExportMode,
    subscribeExportState,
} from "../ui/export-state.js";
import { updatePlayerProgressUi } from "../ui/player-scrubber.js";
import { ingestFiles } from "../ui/ingest.js";
import { pausePlayback } from "../ui/playback-pause.js";
import { activeTrip, state } from "../ui/state.js";
import { hideTripPreparation, showTripPreparation, updateTripPreparationProgress } from "../ui/trip-preparation.js";
import { syncTopbarDrawerLabel } from "../ui/mobile-drawer.js";
import { isRemoteSource, remoteSourceUrl, sourceByteSize } from "../remote-source.js";
import { frameChannels, tripAllCandidates, type VideoCandidate } from "../trips.js";
import { videoAttachedFile } from "../ui/player-video-src.js";
import type { Channel } from "../parsers/types.js";
import type { I18nKey } from "../i18n/keys.js";
import { createLogger } from "../log.js";
import { ApiError, api } from "./api.js";
import { applyCloudEvents } from "./cloud-events.js";
import { clipTripEvents, hydrateCloudGps } from "./cloud-gps.js";
import { clearCutPresentation, isCutPresented, presentCloudTrip } from "./cut-presentation.js";
import {
    applyCloudPosters,
    buildCloudSession,
    canStreamCloudSession,
    cloudStreamUrl,
    refreshCloudPoster,
} from "./cloud-session.js";
import { applyCloudMarkers, bindCloudMarkerSync, clearCloudMarkerSync, serializeTripMarkers } from "./cloud-markers.js";
import { downloadCloudAsset } from "./cloud-opfs.js";
import { ct } from "./copy.js";
import { navigate } from "./navigation.js";
import { parseLibraryRouteTime } from "./route-hit.js";
import { readRoute } from "./routes.js";
import { listPlaylists, type Playlist } from "./playlists.js";
import { setDashbaseExportSink } from "./export-sink.js";
import { bindFollowingDistance, unbindFollowingDistance } from "./following-distance-overlay.js";
import {
    hideLibraryDetailRail as dropLibraryDetailRail,
    showLibraryDetailRail as paintLibraryDetailRail,
} from "./library-detail-rail.js";
import { bindEditorPlatePlayer, hideEditorPlateReadings, showEditorPlateReadings } from "./plate-editor.js";
import { createPlatePlayer } from "./plate-player.js";
import { bindVideoAnalysis, unbindVideoAnalysis } from "./video-analysis-overlay.js";
import { bindEditorPlateHover, unbindEditorPlateHover } from "./plate-hover-editor.js";
import { hidePendingRail as dropPendingRail, showPendingRail as paintPendingRail } from "./pending-rail.js";
import { ensureProductNav, productNavStatus, removeProductNav } from "./product-nav.js";
import { uploadFile } from "./upload.js";
import { storedCut } from "./visible-cut.js";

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

const log = createLogger("cloud-editor");

let openedKey = "";
let openedFile: { name: string; size: number } | null = null;
let openedAssets: AssetMeta[] = [];
let sinkReady = false;
/** Bumped when the cloud editor is covered so a late open cannot resume audio. */
let editorSession = 0;

export function hideCloudEditorChrome(): void {
    suspendCloudEditor();
    removeProductNav();
    openedKey = "";
    openedFile = null;
    openedAssets = [];
    clearCutPresentation();
    setCloudApprove(null);
    setCloudDownload(null);
    clearPlaybackWindow();
    clearCloudMarkerSync();
    hidePendingRail();
    hideLibraryDetailRail();
    setCloudPosterSaver(null);
    unbindEditorPlateHover();
    unbindFollowingDistance();
    unbindVideoAnalysis();
    syncTopbarDrawerLabel("topbar.trips");
    notifyExportStateChanged();
}

export function hideLibraryDetailRail(): void {
    dropLibraryDetailRail();
    hideEditorPlateReadings();
}

export async function showLibraryDetailRail(assetId: string): Promise<void> {
    syncTopbarDrawerLabel("topbar.details");
    await paintLibraryDetailRail(assetId);
    showEditorPlateReadings(assetId);
}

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
    openedAssets = [];
    clearCutPresentation();
    setCloudApprove(null);
    setCloudDownload(null);
    setCloudPosterSaver(null);
    clearPlaybackWindow();
    silenceEditorVideos();
    hideTripPreparation();
    clearCloudMarkerSync();
    unbindEditorPlateHover();
    unbindFollowingDistance();
    unbindVideoAnalysis();
    hideEditorPlateReadings();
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
export async function showPendingRail(preferred: string | null): Promise<string | null> {
    syncTopbarDrawerLabel("topbar.pending");
    const chosen = await paintPendingRail(preferred, {
        onDescribed: () => {
            notifyExportStateChanged();
        },
        onRemoved: (id) => {
            // Cloud delete does not revoke the local blob; stop and drop it so
            // playback cannot continue for a recording that is already gone.
            if (openedKey !== id && !openedKey.split(",").includes(id)) return;
            resetCloudEditor();
        },
    });
    if (chosen) showEditorPlateReadings(chosen);
    else hideEditorPlateReadings();
    return chosen;
}

export function hidePendingRail(): void {
    dropPendingRail();
    hideEditorPlateReadings();
}

/** Local-file editor keeps the trip-list drawer name. */
export function syncLocalDrawerLabel(): void {
    syncTopbarDrawerLabel("topbar.trips");
}

export async function activateCloudEditor(assetIds: string[]): Promise<void> {
    const session = ++editorSession;
    const stillOpen = (): boolean => session === editorSession;
    const status = ensureProductNav();
    bindCloudPosterSaver();
    if (!sinkReady) {
        sinkReady = true;
        setDashbaseExportSink(async (blob, filename) => {
            const live = productNavStatus();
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
                finishCloudChrome(live.asset);
                bindCloudMarkerSync(live.asset.id, live.asset.overlay);
            }
        } catch {
            // Keep the previous approve binding if the refresh fails.
        }
        await showOpenedTrip();
        if (!stillOpen()) {
            silenceEditorVideos();
            return;
        }
        bindEditorPlateHover();
        bindOpenedPlayer();
        seekRequestedMapTime();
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
        // Hash routes keep the upload tray and its queue alive. A ready
        // recording can open while other files are still uploading.
        status.textContent = ct("cloudOpen");
        await openAssets(expanded, status, prepToken);
        if (!stillOpen()) {
            silenceEditorVideos();
            applyRegroup([]);
            return;
        }
        presentOpenedTrip(first.asset);
        bindEditorPlateHover();
        finishCloudChrome(first.asset);
        bindCloudMarkerSync(first.asset.id, first.asset.overlay);
        applyOpenedOverlay(first.asset);
        const liveTrip = activeTrip();
        if (liveTrip && liveTrip.events.length > 0) {
            const { rebuildChartFromTrip } = await import("../ui/chart.js");
            const { refreshMap } = await import("../ui/map.js");
            rebuildChartFromTrip(liveTrip);
            refreshMap(liveTrip);
        }
        openedKey = key;
        bindOpenedPlayer();
        notifyExportStateChanged();
        seekRequestedMapTime();
    } catch (err: unknown) {
        if (!stillOpen()) return;
        openedKey = "";
        log.warn("cloud editor open failed", {
            err: err instanceof Error ? err.message : "error",
        });
        // Script exceptions stay out of the header; our own open errors are already localized.
        status.textContent = err instanceof Error && err.name !== "TypeError" ? err.message : ct("error");
    } finally {
        hideTripPreparation(prepToken);
    }
}

function bindOpenedPlayer(): void {
    const player = createPlatePlayer(openedAssets);
    bindEditorPlatePlayer(player);
    bindFollowingDistance(player, openedAssets);
    bindVideoAnalysis(player);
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
    rememberCut(asset);
    bindPlaybackWindow(asset);
    if (!pending) {
        setCloudApprove(null);
        if (asset.reviewStatus === "approved") bindDownload(asset);
        else setCloudDownload(null);
        return;
    }
    setCloudDownload(null);
    status.textContent = "";
    const fields: { description?: HTMLTextAreaElement; keywords?: HTMLInputElement; playlists?: Set<string> } = {};
    setCloudApprove(
        async (range) => {
            const trip = activeTrip();
            const markers = trip ? serializeTripMarkers(trip) : [];
            const description = (fields.description?.value ?? asset.description ?? "").trim();
            status.textContent = ct("approve");
            if (!description) {
                status.textContent = "";
                const { notify } = await import("../ui/notifications.js");
                notify({ severity: "error", messageKey: "export.approve.error.description" });
                return;
            }
            const endSec = range.endSec ?? trip?.durationSec ?? null;
            const events = trip ? clipTripEvents(trip, range.startSec, endSec) : [];
            try {
                await api(`/api/assets/${asset.id}/approve`, {
                    method: "POST",
                    body: JSON.stringify({
                        description,
                        keywords: splitKeywords(fields.keywords?.value ?? ""),
                        playlistIds: [...(fields.playlists ?? [])],
                        startSec: range.startSec,
                        endSec,
                        overlay: { trimStartSec: range.startSec, trimEndSec: endSec, markers, events },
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
                    navigate("/library");
                }
                return;
            }
            setCloudApprove(null);
            navigate("/library");
        },
        (host) => renderApproveForm(asset, host, fields),
    );
}

/** Applies the stored cut once the trip timeline exists, then opens a requested download. */
function finishCloudChrome(asset: AssetMeta): void {
    const trip = activeTrip();
    if (trip && !exportPanelState.range) {
        exportPanelState.range = { startTripSec: 0, endTripSec: trip.timeline.contentDurationSec };
    }
    rememberCut(asset);
    bindPlaybackWindow(asset);
    if (downloadRequested()) openExportMode();
    notifyExportStateChanged();
}

/** Library playback shows the stored cut; export and re-trim use the original file. */
function presentOpenedTrip(asset: AssetMeta): void {
    const cut = asset.reviewStatus === "approved" ? assetCut(asset) : null;
    const showCut = cut && cut.endSec != null && !state.exportModeOpen && !downloadRequested();
    presentCloudTrip(showCut ? { startSec: cut.startSec, endSec: cut.endSec! } : null);
}

function applyOpenedOverlay(asset: AssetMeta): void {
    const timeline = isCutPresented() ? "cut" : "original";
    applyCloudMarkers(asset.overlay, activeTrip(), timeline);
    const trimStart = timeline === "original" ? (assetCut(asset)?.startSec ?? 0) : 0;
    applyCloudEvents(asset.overlay, activeTrip(), trimStart);
}

let presentingCut = false;

async function refreshPresentedPlayback(): Promise<void> {
    const asset = openedAssets[0];
    if (!asset || !state.active || presentingCut) return;
    const wantCut = Boolean(
        asset.reviewStatus === "approved" &&
            assetCut(asset)?.endSec != null &&
            !state.exportModeOpen &&
            !downloadRequested(),
    );
    if (wantCut === isCutPresented()) {
        applyPlaybackWindow();
        refreshPlaybackChrome();
        return;
    }
    presentingCut = true;
    try {
        presentOpenedTrip(asset);
        applyOpenedOverlay(asset);
        const { rebuildChartFromTrip } = await import("../ui/chart.js");
        const { refreshMap } = await import("../ui/map.js");
        const { playFrame } = await import("../ui/player.js");
        const trip = activeTrip();
        if (trip) {
            rebuildChartFromTrip(trip);
            refreshMap(trip);
        }
        if (state.active) playFrame(state.active.trip, state.active.frame, 0, false, "jump");
        bindPlaybackWindow(asset);
        rememberCut(asset);
    } finally {
        presentingCut = false;
    }
    // Trim handles follow the stored cut on the original timeline. Notify only
    // while export is open so library playback is not restarted.
    if (state.exportModeOpen) notifyExportStateChanged();
}

function bindDownload(asset: AssetMeta): void {
    const cut = assetCut(asset);
    const keepDownload = cloudDownloadIntent();
    setCloudDownload(
        {
            original: () => {
                location.href = `/api/assets/${asset.id}/content?download=1`;
            },
            cut,
            saveCut: (request) => saveCut(asset, request),
        },
        downloadModeRequested(),
    );
    setCloudDownloadIntent(downloadRequested() || keepDownload);
    if (downloadRequested()) openExportMode();
}

function downloadRequested(): boolean {
    return readRoute().params.get("download") === "1";
}

/** Library map opens include `t` in the query as seconds on the presented trip. */
function seekRequestedMapTime(): void {
    const sec = parseLibraryRouteTime(readRoute().params.get("t"));
    if (sec == null) return;
    const trip = activeTrip();
    if (!trip) return;
    seekCloudTrip(Math.min(sec, trip.timeline.contentDurationSec));
}

function downloadModeRequested(): "original" | "custom" {
    return readRoute().params.get("mode") === "custom" ? "custom" : "original";
}

function assetCut(asset: AssetMeta): CloudApproveRequest | null {
    return storedCut(asset.durationSec, asset.overlay);
}

function rememberCut(asset: AssetMeta): void {
    const cut = assetCut(asset);
    if (!cut || !exportPanelState.range) return;
    if (isCutPresented() && cut.endSec != null) {
        exportPanelState.range.startTripSec = 0;
        exportPanelState.range.endTripSec = cut.endSec - cut.startSec;
        return;
    }
    exportPanelState.range.startTripSec = cut.startSec;
    exportPanelState.range.endTripSec = cut.endSec ?? exportPanelState.range.endTripSec;
}

async function saveCut(asset: AssetMeta, request: CloudApproveRequest): Promise<void> {
    const duration = asset.durationSec;
    const endSec = request.endSec;
    const full = endSec == null || (duration != null && request.startSec <= 0.05 && endSec >= duration - 0.05);
    await api(`/api/assets/${asset.id}/trim`, {
        method: "POST",
        body: JSON.stringify(full ? { clear: true } : { startSec: request.startSec, endSec }),
    });
    const live = await api<{ asset: AssetMeta }>(`/api/assets/${asset.id}`);
    bindDownload(live.asset);
    openedAssets = [live.asset, ...openedAssets.slice(1)];
    await refreshPresentedPlayback();
}

function splitKeywords(value: string): string[] {
    return value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
}

function approveField(labelText: string, control: HTMLElement, id: string): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "dashbase-approve-field";
    const label = document.createElement("label");
    label.className = "dashbase-approve-label";
    label.htmlFor = id;
    label.textContent = labelText;
    control.id = id;
    wrap.append(label, control);
    return wrap;
}

function renderApproveForm(
    asset: AssetMeta,
    host: HTMLElement,
    fields: { description?: HTMLTextAreaElement; keywords?: HTMLInputElement; playlists?: Set<string> },
): void {
    const form = document.createElement("div");
    form.className = "dashbase-describe-form dashbase-approve-form";
    const description = document.createElement("textarea");
    description.rows = 5;
    description.maxLength = 4000;
    description.placeholder = ct("description");
    description.value = asset.description ?? "";
    const keywords = document.createElement("input");
    keywords.type = "text";
    keywords.placeholder = ct("keywordsHint");
    keywords.autocomplete = "off";
    const playlistField = document.createElement("div");
    playlistField.className = "dashbase-approve-field";
    playlistField.hidden = true;
    const playlistLabel = document.createElement("span");
    playlistLabel.className = "dashbase-approve-label";
    playlistLabel.id = "dashbase-approve-playlists-label";
    playlistLabel.textContent = ct("addToPlaylist");
    const playlists = document.createElement("div");
    playlists.className = "dashbase-library-detail-playlists";
    playlists.setAttribute("role", "group");
    playlists.setAttribute("aria-labelledby", "dashbase-approve-playlists-label");
    playlistField.append(playlistLabel, playlists);
    fields.description = description;
    fields.keywords = keywords;
    fields.playlists = new Set<string>();
    form.append(
        approveField(ct("description"), description, "dashbase-approve-description"),
        approveField(ct("keywords"), keywords, "dashbase-approve-keywords"),
        playlistField,
    );
    host.append(form);
    void api<{ asset: AssetMeta & { tags?: string[] } }>(`/api/assets/${asset.id}`)
        .then((loaded) => {
            description.value = loaded.asset.description ?? "";
            keywords.value = (loaded.asset.tags ?? []).join(", ");
        })
        .catch(() => undefined);
    void listPlaylists()
        .then((listed) => paintApprovePlaylists(playlistField, playlists, listed, fields.playlists ?? new Set()))
        .catch(() => undefined);
}

function paintApprovePlaylists(field: HTMLElement, host: HTMLElement, listed: Playlist[], selected: Set<string>): void {
    host.replaceChildren();
    field.hidden = listed.length === 0;
    if (listed.length === 0) return;
    for (const playlist of listed) {
        const row = document.createElement("label");
        row.className = "dashbase-library-detail-playlist";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.addEventListener("change", () => {
            if (box.checked) selected.add(playlist.id);
            else selected.delete(playlist.id);
        });
        const name = document.createElement("span");
        name.textContent = playlist.name;
        row.append(box, name);
        host.append(row);
    }
}

let playbackWindow: { start: number; end: number } | null = null;
let playbackListener: ((event: Event) => void) | null = null;
let exportWindowWatchStarted = false;
const PLAYBACK_WINDOW_EVENTS = ["timeupdate", "seeked", "loadedmetadata", "durationchange", "canplay", "play"] as const;

function bindPlaybackWindow(asset: AssetMeta): void {
    clearPlaybackWindow();
    const cut = assetCut(asset);
    if (!cut || cut.endSec == null) {
        refreshPlaybackChrome();
        return;
    }
    playbackWindow = { start: cut.startSec, end: cut.endSec ?? cut.startSec };
    setCloudPlaybackWindow({ startSec: cut.startSec, endSec: cut.endSec });
    playbackListener = applyPlaybackWindow;
    forEachVideoSlot((video) => {
        for (const eventName of PLAYBACK_WINDOW_EVENTS) {
            video.addEventListener(eventName, playbackListener!);
        }
    });
    if (!exportWindowWatchStarted) {
        exportWindowWatchStarted = true;
        subscribeExportState(() => {
            void refreshPresentedPlayback();
            applyPlaybackWindow();
            refreshPlaybackChrome();
        });
    }
    applyPlaybackWindow();
    refreshPlaybackChrome();
}

function applyPlaybackWindow(event?: Event): void {
    const bounds = playbackWindow;
    if (!bounds || state.exportModeOpen) return;
    const fromEvent = event?.currentTarget;
    const video = fromEvent instanceof HTMLVideoElement ? fromEvent : activePlayer();
    if (!video.currentSrc && !video.getAttribute("src")) return;
    if (video.readyState < HTMLMediaElement.HAVE_METADATA) return;
    // A seek issued before the file is seekable can stick with currentTime at 0.
    if (video.seeking) return;
    const seekableEnd = video.seekable.length > 0 ? video.seekable.end(video.seekable.length - 1) : 0;
    if (seekableEnd <= 0) return;
    if (video.currentTime < bounds.start - 0.05) video.currentTime = bounds.start;
    if (video.currentTime > bounds.end) {
        video.currentTime = bounds.end;
        video.pause();
    }
}

function refreshPlaybackChrome(): void {
    if (!state.active) return;
    updatePlayerProgressUi();
}

function clearPlaybackWindow(): void {
    if (playbackListener) {
        forEachVideoSlot((video) => {
            for (const eventName of PLAYBACK_WINDOW_EVENTS) {
                video.removeEventListener(eventName, playbackListener!);
            }
        });
    }
    playbackListener = null;
    playbackWindow = null;
    setCloudPlaybackWindow(null);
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
    openedAssets = assets;
    clearCutPresentation();
    if (canStreamCloudSession(assets) && (await openStreamed(assets, prepToken))) {
        status.textContent = "";
        await rememberOpenedProject(ids);
        return;
    }
    await openDownloaded(assets, status, prepToken);
    status.textContent = "";
    await rememberOpenedProject(ids);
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
    presentOpenedTrip(assets[0]!);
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
    presentOpenedTrip(assets[0]!);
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

/** Remembers the open session. A missing project list must not fail playback or paint the header. */
async function rememberOpenedProject(assetIds: string[]): Promise<void> {
    try {
        await rememberProject(assetIds);
    } catch (err: unknown) {
        log.warn("remember project failed", {
            err: err instanceof Error ? err.message : "error",
        });
    }
}

function bindCloudPosterSaver(): void {
    setCloudPosterSaver({
        saveChannel: savePosterForChannel,
        saveAsset: savePosterForAsset,
    });
}

async function savePosterForAsset(assetId: string): Promise<void> {
    const asset = openedAssets.find((row) => row.id === assetId);
    if (!asset) throw new Error("asset missing");
    const channel = channelForFilename(asset.filename);
    if (!channel) throw new Error("camera missing");
    await savePosterForChannel(channel);
}

async function savePosterForChannel(channel: Channel): Promise<void> {
    const asset = assetPlayingOn(channel);
    if (!asset) throw new Error("asset missing");
    const { captureCameraJpeg } = await import("../ui/player-capture.js");
    const blob = await captureCameraJpeg(channel);
    if (!blob) throw new Error("frame missing");
    await api(`/api/assets/${asset.id}/poster`, {
        method: "PUT",
        headers: { "content-type": "image/jpeg" },
        body: blob,
    });
    asset.hasPoster = true;
    refreshCloudPoster(state.trips, asset.id);
    log.info("poster replaced", { assetId: asset.id, channel, bytes: blob.size });
}

function assetPlayingOn(channel: Channel): AssetMeta | null {
    const file = videoAttachedFile.get(channelPlayers[channel]);
    if (!file) return null;
    return openedAssets.find((asset) => asset.filename === file.name) ?? null;
}

function channelForFilename(filename: string): Channel | null {
    const trip = activeTrip();
    if (!trip) return null;
    for (const frame of trip.frames) {
        for (const channel of frameChannels(frame)) {
            if (frame.channels[channel]?.file.name === filename) return channel;
        }
    }
    return null;
}

async function rememberProject(assetIds: string[]): Promise<void> {
    const key = [...assetIds].sort().join(",");
    const existing = await api<{ projects?: { assetIds?: string[] }[] }>("/api/projects");
    const projects = Array.isArray(existing.projects) ? existing.projects : [];
    const already = projects.some((project) => [...(project.assetIds ?? [])].sort().join(",") === key);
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
