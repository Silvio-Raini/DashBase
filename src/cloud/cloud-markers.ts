import { addMarker, deleteMarker, markersForTrip, subscribeMarkers } from "../ui/annotations.js";
import { activeTrip } from "../ui/state.js";
import type { Trip } from "../trips.js";
import { api } from "./api.js";

export interface CloudOverlayMarker {
    offsetSec?: number;
    text?: string;
}

interface CloudOverlay {
    trimStartSec?: number;
    trimEndSec?: number | null;
    markers?: CloudOverlayMarker[];
    [key: string]: unknown;
}

let openedAssetId = "";
let openedOverlay: CloudOverlay = {};
let applyingRemote = false;
let saveTimer = 0;
let unsubscribe: (() => void) | null = null;

/** Starts syncing the open cloud recording's markers to its asset overlay. */
export function bindCloudMarkerSync(assetId: string, overlay: unknown): void {
    openedAssetId = assetId;
    openedOverlay = asOverlay(overlay);
    unsubscribe ??= subscribeMarkers(() => scheduleSave());
}

export function clearCloudMarkerSync(): void {
    openedAssetId = "";
    openedOverlay = {};
    applyingRemote = false;
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = 0;
    }
    unsubscribe?.();
    unsubscribe = null;
}

/** Replaces trip pins with the overlay stored on the cloud asset. */
export function applyCloudMarkers(
    overlay: unknown,
    trip: Trip | null = activeTrip(),
    timeline: "cut" | "original" = "cut",
): void {
    if (!trip) return;
    const markers = asOverlay(overlay).markers ?? [];
    applyingRemote = true;
    try {
        for (const existing of markersForTrip(trip)) {
            deleteMarker(existing.id, false);
        }
        const trim =
            timeline === "cut" && typeof overlayTrimStart(overlay) === "number" ? overlayTrimStart(overlay)! : 0;
        for (const marker of markers) {
            if (!marker.text || marker.offsetSec == null || !Number.isFinite(marker.offsetSec)) continue;
            const relative = marker.offsetSec - trim;
            if (relative < 0) continue;
            if (trip.timeline.contentDurationSec > 0 && relative > trip.timeline.contentDurationSec + 0.05) continue;
            addMarker(trip, (trip.startUtc + relative) * 1000, marker.text);
        }
    } finally {
        applyingRemote = false;
    }
}

export function serializeTripMarkers(trip: Trip): CloudOverlayMarker[] {
    return markersForTrip(trip).map((marker) => ({
        offsetSec: marker.anchor?.offsetSec ?? marker.utc / 1000 - trip.startUtc,
        text: marker.text,
    }));
}

function scheduleSave(): void {
    if (!openedAssetId || applyingRemote) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
        saveTimer = 0;
        void flushSave();
    }, 400);
}

async function flushSave(): Promise<void> {
    const assetId = openedAssetId;
    const trip = activeTrip();
    if (!assetId || !trip) return;
    const overlay: CloudOverlay = {
        ...openedOverlay,
        markers: serializeTripMarkers(trip),
    };
    openedOverlay = overlay;
    try {
        await api(`/api/assets/${assetId}`, {
            method: "PATCH",
            body: JSON.stringify({ overlay }),
        });
    } catch {
        // Keep editing; the next marker change retries the same overlay.
    }
}

function asOverlay(value: unknown): CloudOverlay {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return { ...(value as CloudOverlay) };
}

function overlayTrimStart(value: unknown): number | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const trim = (value as CloudOverlay).trimStartSec;
    return typeof trim === "number" && Number.isFinite(trim) ? trim : null;
}
