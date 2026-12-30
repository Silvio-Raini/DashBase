import { initPlayerCameraFlip } from "./ui/player-camera-flip.js";
import { initMobileViewNav } from "./ui/mobile-view-nav.js";
// Editor orchestrator. Vanilla DOM, no framework. The portable build starts
// here; the hosted build starts in dashbase-entry.ts and loads this when an editor route opens.
//
// Thin orchestrator shell: imports modules from ui/* and wires them via
// init callbacks. All meaningful logic lives in the modules:
//
//   ui/state.ts        - AppState singleton and helpers (activeFrame, activeCandidate)
//   ui/dom.ts          - DOM references, channelPlayers, $id/$sel
//   ui/format.ts       - pure formatters (formatTime, formatDuration, ...)
//   ui/theme.ts        - theme colors, getCssVar, refresh on prefers-color-scheme change
//   ui/notifications.ts - bell drawer + toast stack (replaces the old status bar)
//   ui/empty-state.ts  - empty-state and codec-unsupported overlay
//   ui/ingest-overlay.ts - blocking ingest overlay
//   ui/lang-switcher.ts - language toggle
//   ui/mobile-drawer.ts - mobile sidebar drawer
//   ui/sidebar-resize.ts / ui/player-resize.ts - drag-handle resizers
//   ui/sidebar.ts      - trip sidebar renderer
//   ui/ingest.ts       - discovery/sidecars plus progressive recording ingest
//   ui/file-sources.ts - <input webkitdirectory> + DnD
//   ui/map.ts          - map, mini-map, markers, popup, expand/collapse, marker rAF
//   ui/viewer-map-registry.ts - maplibre loading, shared map style, recovery
//   ui/chart.ts        - chart.js strip, cursor plugin, no-gps tooltip
//   ui/export-panel.ts - inline range-export panel (options/progress/done/error)
//   ui/player.ts       - playFrame, multichannel grid, toolbar, keyboard, scrubber

// CSS import order matters:
//  1) maplibre-gl.css FIRST - our rules must override map defaults.
//  2) fonts.css SECOND - @font-face for self-hosted fonts; Vite inlines
//     them into the shared CSS bundle, avoiding render-blocking @import.
//     The woff2 files live in public/fonts/ and are fetched on first use.
//  3) tokens.css THIRD - all --dc-* design-system variables.
//  4) styles/index.css FOURTH - aggregator that @imports component
//     stylesheets in cascade order. Individual files live under
//     styles/components and styles/modals; the aggregator keeps imports
//     here trivial and lets Vite inline everything into one prod bundle.
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/index.css";

import { initAppShell } from "./app-shell.js";
import { getCurrentLang } from "./i18n/index.js";
import { createLogger } from "./log.js";
import { APP_VERSION } from "./version.js";
import { initPortableUpdates } from "./portable/updates.js";

import { surfaceDegradedCapabilities, surfaceMapUnavailable } from "./ui/capability-gate.js";
import { cancelCameraDrag, initCamerasMenu, renderCamerasMenu } from "./ui/cameras-menu.js";
import { dom } from "./ui/dom.js";
import { syncEmptyState } from "./ui/empty-state.js";
import { initFileSources, openRecordingFiles, openRecordingFolder } from "./ui/file-sources.js";
import { initFolderSources } from "./ui/folder-sources.js";
import { initPersistentFolders } from "./ui/persistent-folders.js";
import { initAnnotations, markersForTrip, registerMarkersRestampedHook } from "./ui/annotations.js";
import { initTripMetaModal, openTripMetaModal } from "./ui/trip-meta-modal.js";
import { initTimelineMarkers, refreshTimelineMarkers } from "./ui/timeline-markers.js";
import { initMarkerListModal } from "./ui/marker-list-modal.js";
import { initMarkerModal } from "./ui/marker-modal.js";
import { flushPendingSidecarWrites, initAnnotationsSidecar } from "./ui/annotations-sidecar.js";
import { initNotesNudge } from "./ui/notes-nudge.js";
import { rebuildChartFromTrip, registerTimelineOverlaySync } from "./ui/chart.js";
import { initIngestOverlay } from "./ui/ingest-overlay.js";
import { notify } from "./ui/notifications.js";
import { initMapSettingsPopover } from "./ui/map-settings-popover.js";
import { initGpsSyncModal, openGpsSync } from "./ui/gps-sync-modal.js";
import { notifyUnmatchedDirectoryGps } from "./ui/gps-sync-nudge.js";
import { registerCameraTimezoneHandler } from "./ui/camera-timezone.js";
import { applyRecordingCameraTimezone, commitRecordingTripsWhilePreservingIngest } from "./ui/ingest-regroup.js";
import { setSettingsEditorHooks } from "./ui/settings-editor-hooks.js";
import { initSettingsModal } from "./ui/settings-modal.js";
import { initNoRecordingsModal } from "./ui/no-recordings-modal.js";
import { isIntentionalNavigation } from "./ui/nav-intent.js";
import { initUnsupportedFormatsModal } from "./ui/unsupported-formats-modal.js";
import { initIosFolderWarningModal } from "./ui/ios-folder-warning-modal.js";
import { initMissing70maiGpsModal } from "./ui/missing-70mai-gps-modal.js";
import { initUploadWarningModal } from "./ui/upload-warning-modal.js";
import { initWebglEnableModal } from "./ui/webgl-enable-modal.js";
import {
    abortDeferredGpsForTripOpen,
    loadDeferredGpsForTrip,
    loadDeferredGpsInBackground,
    isCurrentTripOpen,
    takeTripOpenToken,
} from "./ui/deferred-gps.js";
import {
    claimForegroundTripPreparation,
    getDeferredGpsConcurrency,
    prepareTripForPlayback,
} from "./ui/progressive-ingest.js";
import { initTripPreparation } from "./ui/trip-preparation.js";
import { closeTripMapOverTrip, initTripMap } from "./ui/trip-map.js";
import { subscribeTripMapSearch, tripMapPassesFor } from "./ui/trip-map-search.js";
import { initHotkeysModal } from "./ui/hotkeys-modal.js";
import { initWhatsNewModal } from "./ui/whats-new-modal.js";
import { openExportMode, setRange } from "./ui/export-state.js";
import { initExportMode } from "./ui/export-mode.js";
import { initExportPanel } from "./ui/export-panel.js";
import { initExportTrimBar } from "./ui/export-trim-bar.js";
import { initPlayerBlur } from "./ui/player-blur.js";
import { initPlayerAnalysisPreview } from "./ui/player-analysis-preview.js";
import { cancelTrackPass } from "./ui/blur-track.js";
import { setDroppedRegionPassCanceller, subscribeBlurTripRegroup } from "./ui/blur-regions-state.js";
import { initPlayerCrop } from "./ui/player-crop.js";
import { initPlayerOverlays } from "./ui/player-overlays.js";
import { initTimelineRange } from "./ui/timeline-range.js";
import { initTopPanel } from "./ui/top-panel.js";
import { initViewMenu } from "./ui/view-menu.js";
import { initFeedbackModal } from "./ui/feedback.js";
import { initRecognitionHelp } from "./ui/recognition-help.js";
import { prewarmIndexer } from "./indexer.js";
import { loadChart } from "./ui/chart.js";
import { prewarmGpsExtract } from "./ui/gps-extract-shim.js";
import { prewarmIngest } from "./ui/ingest-shim.js";
import { isMapAvailable, refreshMap } from "./ui/map.js";
import { loadMaplibre } from "./ui/viewer-map-registry.js";
import { holdTripPreviews, prewarmPreview, schedulePopulateTripPreviews } from "./ui/trip-preview.js";
import { initMobileDrawer } from "./ui/mobile-drawer.js";
import { registerRegroupAppliedListener } from "./ui/apply-regroup.js";
import { setCloudTripOpener, setCloudTripSeeker } from "./ui/cloud-trip-open.js";
import {
    applyComposition,
    getTripCurrentTime,
    openTripAtContentSec,
    playFrame,
    playTripEvent,
    reconcileActiveTripAfterRegroup,
    seekThenPlay,
} from "./ui/player.js";
import { initTripUi } from "./ui/trip-ui-init.js";
import { type Trip, tripAllCandidates, wallToContentSec } from "./trips.js";
import {
    captureTripMomentTarget,
    captureTripOpenTarget,
    closestEventIndex,
    resolveTripOpenTarget,
    withPreparedRecordingKeys,
    type ResolvedTripOpen,
    type TripOpenTarget,
} from "./ui/trip-open-target.js";
import { initOnboarding, pickTripOpenTour, resetOnboarding, runTripOpenTour } from "./ui/onboarding.js";
import { clearOpeningTrip, initSidebar, renderTrips, syncSortControls, updateTripPreview } from "./ui/sidebar.js";
import { initSidebarResize } from "./ui/sidebar-resize.js";
import { activeTrip, state } from "./ui/state.js";

// groupTrips replaces Trip objects even when the selected file survives. Keep
// the already-open viewer on that file while refreshing every trip-scoped
// timeline consumer after the positional active index has been remapped.
registerRegroupAppliedListener(reconcileActiveTripAfterRegroup);

const appLog = createLogger("app");
const capabilityFatal = initAppShell();

// Warn before close/reload. No backend: loaded trips and the index live
// only in the current tab's memory - reload resets state, files on disk
// remain but need re-indexing. The browser shows its own generic prompt
// ("Leave site?"), we can't customize the text. iOS Safari does not fire
// beforeunload - no warning there, known limitation.
// Triggers when trips are loaded OR an ingest is in progress.
window.addEventListener("beforeunload", (ev) => {
    if (state.trips.length === 0 && state.ingestController === null) return;
    // A deliberate language switch already confirmed the loss via its own modal -
    // don't stack the browser's generic prompt on top.
    if (isIntentionalNavigation()) return;
    ev.preventDefault();
    // returnValue = "" for legacy compat (some engines ignore preventDefault
    // without it). The text is not shown; the browser uses its own prompt.
    ev.returnValue = "";
});

// GPS calibration stays scoped to the open trip or an explicit set of loaded
// trips from the same camera.
initGpsSyncModal({ getTripCurrentTime });
registerCameraTimezoneHandler((trip, offsetSec) => {
    applyRecordingCameraTimezone(trip, offsetSec);
    renderTrips();
});
setSettingsEditorHooks({
    regroupLoadedTrips: () => {
        const allCandidates = state.trips.flatMap((trip) => tripAllCandidates(trip));
        commitRecordingTripsWhilePreservingIngest(allCandidates);
        renderTrips();
        schedulePopulateTripPreviews(state.trips, updateTripPreview);
    },
    refreshTripSurfaces: (trip) => {
        renderTrips();
        if (!trip) return;
        rebuildChartFromTrip(trip);
        refreshMap(trip);
    },
    flushPendingWrites: flushPendingSidecarWrites,
    resetOnboarding,
});
// The hosted shell owns the settings modal and loads it on first use.
if (__PORTABLE__) initSettingsModal();
initMapSettingsPopover();
initIngestOverlay();
initUnsupportedFormatsModal();
initNoRecordingsModal();
initTripPreparation();
initHotkeysModal();
if (!__PORTABLE__) initWhatsNewModal();
// "View" dialog - the cameras section (arrangement on multi-camera trips,
// reflection on every trip), then chart/strip/readout toggles plus the map's
// off/mini/large control. Reads visibility from localStorage; map.ts registers
// the layout transition handler once MapLibre is ready.
initViewMenu({
    button: dom.viewMenuButton,
    popover: dom.viewMenuPopover,
    onOpen: renderCamerasMenu,
    onClose: cancelCameraDrag,
    panels: {
        // Hide ONLY the canvas (not the whole .player-chart box), otherwise
        // the whole-trip row and ruler inside would also disappear when
        // "unchecking the chart". chart-axis-labels are tied to the canvas via
        // :has() in CSS - they hide by cascade. The ruler stays visible - the
        // time-scale is useful even without the speed chart. The .player-chart
        // height is recomputed via :has(...) in viewer.css.
        chart: dom.chartCanvas,
        // The events layer is painted on the chart canvas; chart.ts reads
        // isPanelShown("strip") and redraws on view-panel notifications.
        strip: null,
        // We do NOT pass the map element - view-menu only stores the
        // preference and notifies subscribers. The only writer for
        // .mini-map.hidden is applyMapLayout in map.ts, subscribed via
        // subscribeViewPanels, which accounts for map-expanded / no-gps /
        // preference in one place.
        map: null,
        // The whole readout row: its grid track is `auto`, so hiding the
        // element collapses the row to nothing.
        readout: dom.metrics.readout,
    },
});
initExportMode();
initMobileViewNav((index, saveClip) => {
    if (state.active) void openTripEvent(state.active.trip, index, saveClip);
});
initTopPanel();
initExportPanel({ onCompositionApply: applyComposition });
initExportTrimBar({ getTripCurrentTime, seekThenPlay });
initTimelineRange();
initPlayerOverlays();
initPlayerCrop();
initPlayerCameraFlip();
initCamerasMenu();
initPlayerBlur();
if (!__PORTABLE__) initPlayerAnalysisPreview();
// A regroup that drops a blur zone (merge/split changed its file set) must also
// abort that zone's in-flight Follow pass, or the orphaned pass keeps holding
// the tracker worker's single-pass gate. Wired here (not a direct import in
// blur-regions-state) to keep that module out of blur-track's import graph.
if (!__PORTABLE__) setDroppedRegionPassCanceller(cancelTrackPass);
subscribeBlurTripRegroup((_oldTrips, _newTrips, invalidatedRegionCount) => {
    if (invalidatedRegionCount > 0) notify({ severity: "warn", messageKey: "export.blur.regroupChanged" });
});
initFeedbackModal();
initRecognitionHelp();
// Wire the "turn the map on" guide before surfaceDegradedCapabilities() below
// may auto-open it on a recoverable WebGL gap.
initWebglEnableModal();
initSidebarResize();
initMobileDrawer();
// Onboarding tours: only wires live re-localization here; the tours themselves
// fire from their own seams (ingest done, trip open, export open).
initOnboarding();
if (__LOCAL_FILES__) {
    // Both warnings come before initFileSources: its buttons show them.
    initUploadWarningModal();
    initIosFolderWarningModal();
    initFileSources();
    initMissing70maiGpsModal(openRecordingFiles, () => void openRecordingFolder());
    // The folder rows above the trip list: where the loaded trips came from and
    // whether that folder is remembered. Wired before the first ingest can
    // register a source into it.
    initFolderSources();
}
// Persistent-folder mode (Chromium): recent-folder chips on the landing.
// Needs notifications and the ingest overlay, both initialized above. Its
// first IndexedDB read can add a variable-height block above the capability
// list, so returning users keep the splash until that geometry is settled.
// First visits can reveal prerendered content earlier because the bootstrap
// verifies there is no stored database. A failed read leaves an empty block.
void (__LOCAL_FILES__ ? initPersistentFolders() : Promise.resolve())
    .catch((err: unknown) => {
        appLog.warn("recent folders init failed", {
            err: err instanceof Error ? err.message : String(err),
        });
    })
    .then(() => {
        // dc:ready marks editor readiness. The portable splash fades on it
        // once settled folder geometry has painted; the hosted splash waits
        // for dashbase:ready instead. The inline watchdog covers a failed
        // bundle or stuck storage.
        requestAnimationFrame(() => {
            dispatchEvent(new Event("dc:ready"));
            if (__PORTABLE__) initPortableUpdates(APP_VERSION, getCurrentLang());
        });
    });
// Trip annotations: load the stored records before the first ingest can
// render cards; wire the name/note editor, the timeline-marker layer (pins
// reposition through the chart's overlay-sync hook), the marker editor and the
// per-trip marker list.
// The store answers async - if the index-cache restore painted trip cards
// first, this repaints them with their names/stars/notes.
initAnnotations(() => {
    renderTrips();
    refreshTimelineMarkers();
});
initTripMetaModal();
initTimelineMarkers();
initMarkerModal({ onChanged: refreshTimelineMarkers });
initMarkerListModal({ onChanged: refreshTimelineMarkers });
registerTimelineOverlaySync(refreshTimelineMarkers);
// Progressive clock refinement can move a provisional marker's UTC; repaint
// timeline pins after it is re-stamped.
registerMarkersRestampedHook(refreshTimelineMarkers);
if (__LOCAL_FILES__) {
    // Notes-file replica of all annotations (Chromium): a file discovered in the
    // opened recording folder takes priority, otherwise the last-used file stays.
    initAnnotationsSidecar();
    // One-shot offer of that notes file at the user's first annotation.
    initNotesNudge();
}

function reportTripOpenFailure(openToken: number, tripIdx: number, err?: unknown): void {
    if (err !== undefined) appLog.error(`trip open failed (trip ${tripIdx})`, err);
    if (!isCurrentTripOpen(openToken)) return;
    clearOpeningTrip();
    notify({ severity: "error", messageKey: "status.tripOpenFailed" });
}

/**
 * Completes the shared asynchronous front half of every trip-open action.
 * The token is minted before the first await, so a newer click always wins.
 */
async function prepareTripOpen(
    target: TripOpenTarget,
    originalTripIdx: number,
    openToken: number,
): Promise<ResolvedTripOpen | null> {
    const initialLocation = resolveTripOpenTarget(state.trips, target);
    if (!initialLocation) {
        reportTripOpenFailure(openToken, originalTripIdx);
        return null;
    }

    const releasePriority = claimForegroundTripPreparation();
    // A failed viewer download can finish this open while the independent data
    // branch still runs. Its late completion must not start GPS or change the UI.
    let isPreparing = true;
    const prepareData = async (): Promise<TripOpenTarget | null> => {
        const preparation = await prepareTripForPlayback(
            initialLocation.tripIdx,
            target.exactFrame ? initialLocation.frameIdx : undefined,
        );
        if (!isPreparing || !isCurrentTripOpen(openToken)) return null;
        if (preparation.status === "ready") {
            // The read gate may skip a damaged leading clip, replace a repaired File
            // object and finish before viewer initialization. Resolve its stable keys
            // against the latest trip list instead of trusting the original indices.
            const playableTarget = withPreparedRecordingKeys(target, preparation.recordingKeys);
            const readyLocation = resolveTripOpenTarget(state.trips, playableTarget);
            if (!readyLocation) {
                reportTripOpenFailure(openToken, originalTripIdx);
                return null;
            }

            // A selected trip is one atomic viewer payload: do not start video while
            // a deferred full-file GPS scan can still add the map and chart later.
            const gpsResult = await loadDeferredGpsForTrip(readyLocation.tripIdx, {
                concurrency: getDeferredGpsConcurrency(),
            });
            if (!isPreparing || !isCurrentTripOpen(openToken)) return null;
            if (gpsResult !== "ready") {
                if (gpsResult === "failed") {
                    reportTripOpenFailure(openToken, originalTripIdx);
                    return null;
                }
                clearOpeningTrip();
                return null;
            }

            return playableTarget;
        }

        clearOpeningTrip();
        if (preparation.status === "unreadable") {
            notify({ severity: "error", messageKey: "status.tripOpenFailed" });
        }
        return null;
    };

    // Storage priority belongs to the recording read, including cancellation
    // cleanup. A pending or failed viewer download must not extend or cut it short.
    const dataPreparation = prepareData().finally(releasePriority);
    let hasViewerFailure = false;
    // Handle the viewer outcome even when data cancellation returns first. A
    // later network failure must not turn that completed cancellation into a toast.
    const viewerInitialization = initTripUi().then(
        () => ({ status: "ready" }) as const,
        (err: unknown) => {
            hasViewerFailure = true;
            if (isPreparing) {
                isPreparing = false;
                abortDeferredGpsForTripOpen(openToken);
            }
            return { status: "failed", err } as const;
        },
    );
    try {
        // Run the complete metadata → GPS chain alongside viewer initialization;
        // a slow map/chart download must not leave selected-trip analysis idle.
        const playableTarget = await dataPreparation;
        if (!isCurrentTripOpen(openToken)) return null;
        if (!playableTarget && !hasViewerFailure) return null;
        const viewer = await viewerInitialization;
        if (viewer.status === "failed") throw viewer.err;
        if (!playableTarget || !isCurrentTripOpen(openToken)) return null;

        // GPS clock evidence or background metadata can regroup trips while the
        // viewer loads. Resolve stable recording identities only after both finish.
        const finalLocation = resolveTripOpenTarget(state.trips, playableTarget);
        if (finalLocation) return finalLocation;
        reportTripOpenFailure(openToken, originalTripIdx);
        return null;
    } finally {
        isPreparing = false;
    }
}

/** Every user open of a trip starts here: the map laid over the previous trip gives the viewer back first. */
function beginTripOpen(target: TripOpenTarget | null): number {
    closeTripMapOverTrip();
    return takeTripOpenToken(target?.tripKeys);
}

async function openTripFrame(tripIdx: number, requestedFrameIdx?: number): Promise<void> {
    const target = captureTripOpenTarget(state.trips, tripIdx, requestedFrameIdx);
    const openToken = beginTripOpen(target);
    if (!target) {
        reportTripOpenFailure(openToken, tripIdx);
        return;
    }
    // Background previews wait for the open's reads. playFrame holds them
    // again for its first video load before this hold is released.
    const releasePreviews = holdTripPreviews();
    try {
        const prepared = await prepareTripOpen(target, tripIdx, openToken);
        if (!prepared) return;

        // First-run onboarding introduces the controls before the clip rolls.
        // With a tour, playback starts paused and resumes on any tour exit.
        const trip = state.trips[prepared.tripIdx];
        const tour = trip ? pickTripOpenTour(trip) : null;
        playFrame(prepared.tripIdx, prepared.frameIdx, undefined, /* autoPlay */ tour === null);
        notifyUnmatchedDirectoryGps(activeTrip(), openGpsSync);
        if (tour) {
            runTripOpenTour(tour, () => void dom.player.play().catch(() => {}));
        } else if (!isMapAvailable()) {
            // Contextual WebGL guidance is intentionally delayed until the user
            // opens footage, and never stacked over first-run onboarding.
            void surfaceMapUnavailable();
        }
    } catch (err) {
        reportTripOpenFailure(openToken, tripIdx, err);
    } finally {
        releasePreviews();
    }
}

async function openTripEvent(tripIdx: number, eventIndex: number, saveClip = false): Promise<void> {
    const target = captureTripOpenTarget(state.trips, tripIdx, undefined, eventIndex);
    const openToken = beginTripOpen(target);
    if (!target) {
        reportTripOpenFailure(openToken, tripIdx);
        return;
    }
    const releasePreviews = holdTripPreviews();
    try {
        const prepared = await prepareTripOpen(target, tripIdx, openToken);
        if (!prepared) return;

        // prepareTripOpen has already completed GPS extraction. Resolve the
        // event against the final event list produced by that data.
        const resolved = resolveTripOpenTarget(state.trips, target);
        const trip = resolved ? state.trips[resolved.tripIdx] : null;
        const nextEventIndex =
            trip && target.momentUtc !== null ? closestEventIndex(trip.events, target.momentUtc) : -1;
        if (!resolved || nextEventIndex < 0) {
            reportTripOpenFailure(openToken, tripIdx);
            return;
        }
        playTripEvent(resolved.tripIdx, nextEventIndex);
        notifyUnmatchedDirectoryGps(activeTrip(), openGpsSync);
        if (saveClip && trip) {
            const event = trip.events[nextEventIndex]!;
            openExportMode();
            setRange(event.relSec - 10, event.relSec + 10);
        }
        // Seeking inside the already-active trip does not call playFrame, so it
        // needs to release the click-feedback spinner explicitly.
        clearOpeningTrip();
    } catch (err) {
        reportTripOpenFailure(openToken, tripIdx, err);
    } finally {
        releasePreviews();
    }
}

/**
 * Opens the trip paused at a moment on its clock, such as a pass through a
 * place. `momentAfterPreparation` gives the moment again once the trip is
 * prepared, for a moment tied to a clip rather than to the GPS clock.
 */
async function openTripAtMoment(
    tripIdx: number,
    momentUtc: number,
    momentAfterPreparation?: (trip: Trip) => number | null,
): Promise<void> {
    const target = captureTripMomentTarget(state.trips, tripIdx, momentUtc);
    const openToken = beginTripOpen(target);
    if (!target) {
        reportTripOpenFailure(openToken, tripIdx);
        return;
    }
    const releasePreviews = holdTripPreviews();
    try {
        const prepared = await prepareTripOpen(target, tripIdx, openToken);
        if (!prepared) return;
        // Preparation can regroup trips; find the moment's trip again and
        // place the moment on its final timeline.
        const resolved = resolveTripOpenTarget(state.trips, target);
        const trip = resolved ? state.trips[resolved.tripIdx] : null;
        if (!resolved || !trip) {
            reportTripOpenFailure(openToken, tripIdx);
            return;
        }
        const finalMomentUtc = momentAfterPreparation?.(trip) ?? momentUtc;
        openTripAtContentSec(resolved.tripIdx, wallToContentSec(trip.timeline, finalMomentUtc));
        notifyUnmatchedDirectoryGps(activeTrip(), openGpsSync);
        // First-run onboarding as on any trip open. The trip stays paused at
        // its moment afterwards: there is no playback to resume.
        const tour = pickTripOpenTour(trip);
        if (tour) runTripOpenTour(tour, () => {});
        // Seeking inside the already-active trip does not call playFrame.
        clearOpeningTrip();
    } catch (err) {
        reportTripOpenFailure(openToken, tripIdx, err);
    } finally {
        releasePreviews();
    }
}

/**
 * Opens the trip at its marker. A marker sits at an offset inside its clip;
 * preparing the trip can refine the clip's clock, so its moment is read again
 * from the prepared trip.
 */
function openTripAtMarker(tripIdx: number, markerId: string): void {
    const trip = state.trips[tripIdx];
    const marker = trip ? markersForTrip(trip).find((item) => item.id === markerId) : undefined;
    if (!marker) return;
    void openTripAtMoment(tripIdx, marker.utc / 1000, (prepared) => {
        const moved = markersForTrip(prepared).find((item) => item.id === markerId);
        return moved ? moved.utc / 1000 : null;
    });
}

/** Under a place filter a trip opens at its first pass through the place. */
function openTripFromList(tripIdx: number): Promise<void> {
    const pass = tripMapPassesFor(tripIdx)[0];
    return pass ? openTripAtMoment(tripIdx, pass.unixSeconds) : openTripFrame(tripIdx);
}

setCloudTripOpener(openTripFromList);
setCloudTripSeeker((contentSec) => {
    if (!state.active) return;
    openTripAtContentSec(state.active.trip, contentSec);
});

initSidebar({
    onEditTripMeta: openTripMetaModal,
    onPlayTrip: openTripFromList,
    onPlayFrame: openTripFrame,
    onPlayTripEvent: openTripEvent,
});
// The map of all trips replaces the empty-viewer card; turning it on or off
// re-renders that card. Its trip markers open their trip at their moment.
initTripMap({
    onSurfaceChange: syncEmptyState,
    onOpenMarker: openTripAtMarker,
    readTripGps: (tripIdx, signal) =>
        loadDeferredGpsInBackground(tripIdx, { signal, concurrency: getDeferredGpsConcurrency() }),
});
// The place and the map frame filter the list; it follows their results.
subscribeTripMapSearch(renderTrips);

// Sort-controls and empty-state sync on sidebar DOM nodes (visible in
// landing mode via their own styles, but body.no-trips hides the sidebar
// entirely - safe no-op for the landing page).
syncSortControls();
syncEmptyState();

// T9 pulled the heavy viewer libs (maplibre ~1MB, chart) and the ingest worker
// chunks off the landing critical path - lazy on first use. That keeps the
// landing light, but "lazy on first use" must not become "make the user wait
// at the seam": on a slow connection the just-in-time fetch is visible right
// when the user drops a folder (worker chunks) or opens a trip (map/chart). So
// after the landing's load event, warm the whole ingest -> view path in the
// background at idle priority. Vendor loaders are memoized and worker prewarm
// keeps the spawned slot, so the real ingest and first trip-open reuse warm
// chunks instead of starting a fresh download. An idle main thread can still
// be waiting for images and fonts; wait for load before allowing speculative
// downloads to compete with those critical resources.
//
// mediabunny is NOT in this list: its main-thread graph is materially heavy and
// only needed after the user supplies a recording (codec probe) or starts an
// export. Keep that as a real capability boundary instead of downloading it for
// every landing-page visit; worker prewarm is independent because each worker
// self-bundles its media code.
function prefetchDeferredLibs(): void {
    const warm = (): void => {
        // Viewer libs (trip-open).
        void loadMaplibre().catch(() => {});
        void loadChart().catch(() => {});
        // Ingest path (drop folder): the four worker chunks the pipeline
        // spawns (classify, GPS extract, MP4 index, first-frame preview).
        // Each prewarm spawns one slot and keeps it for reuse. Guarded: a
        // synchronous throw in one prewarm (e.g. `new Worker` on a
        // half-broken engine the capability gate did not flag fatal) would
        // otherwise skip the rest AND escape warm() uncaught from the
        // rIC/timeout callback. Prewarm is best-effort - the real ingest
        // respawns on demand - so swallow with a log.
        try {
            prewarmIngest();
            prewarmGpsExtract();
            prewarmIndexer();
            prewarmPreview();
        } catch (err) {
            appLog.warn("deferred prewarm threw", { err: String(err) });
        }
    };
    const ric = (
        window as Window & {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        }
    ).requestIdleCallback;
    if (ric) {
        ric(warm, { timeout: 4000 });
    } else {
        // Safari < 17 has no requestIdleCallback - a short timeout keeps the
        // warm-up off the critical first paint without it.
        setTimeout(warm, 1500);
    }
}
// Skip eager worker prewarm on a fatal browser - `new Worker` would throw on a
// Worker-less engine and the gate already blocks all interaction.
if (!capabilityFatal) {
    if (!__PORTABLE__) {
        if (document.readyState === "complete") {
            prefetchDeferredLibs();
        } else {
            window.addEventListener("load", prefetchDeferredLibs, { once: true });
        }
    }
    // Proactive heads-up for user-visible degraded gaps (no map / no editor /
    // no H.264 decode). Notifications are initialized above; this fires once per
    // gap-set (persisted) so it does not nag every session.
    surfaceDegradedCapabilities();
}
