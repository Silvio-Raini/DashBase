import type { TripEvent } from "../events.js";
import type { Trip } from "../trips.js";
import type { CloudOverlayEvent } from "./cloud-gps-points.js";

/** Applies Freischalten-stored events when detectEvents has nothing to work with. */
export function applyCloudEvents(overlay: unknown, trip: Trip | null, trimStartSec = 0): void {
    if (!trip || trip.events.length > 0) return;
    const events = readOverlayEvents(overlay);
    if (events.length === 0) return;
    const next: TripEvent[] = [];
    for (const event of events) {
        if (event.kind !== "brake" || !Number.isFinite(event.offsetSec) || event.offsetSec < 0) continue;
        const relSec = event.offsetSec + trimStartSec;
        if (trip.durationSec > 0 && relSec > trip.durationSec + 0.05) continue;
        next.push({
            kind: "brake",
            unixSeconds: trip.startUtc + relSec,
            relSec,
            severity: Number.isFinite(event.severity) ? event.severity : 0,
            recordIndex: 0,
        });
    }
    next.sort((a, b) => a.unixSeconds - b.unixSeconds);
    trip.events = next;
}

function readOverlayEvents(value: unknown): CloudOverlayEvent[] {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const raw = (value as { events?: unknown }).events;
    if (!Array.isArray(raw)) return [];
    const events: CloudOverlayEvent[] = [];
    for (const item of raw.slice(0, 500)) {
        if (!item || typeof item !== "object") continue;
        const row = item as { offsetSec?: unknown; kind?: unknown; severity?: unknown };
        const offsetSec = typeof row.offsetSec === "number" ? row.offsetSec : Number(row.offsetSec);
        const severity = typeof row.severity === "number" ? row.severity : Number(row.severity);
        if (!Number.isFinite(offsetSec) || offsetSec < 0) continue;
        if (row.kind !== "brake") continue;
        events.push({
            offsetSec,
            kind: "brake",
            severity: Number.isFinite(severity) ? severity : 0,
        });
    }
    return events;
}
