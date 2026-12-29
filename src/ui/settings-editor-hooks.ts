// Editor-side reactions to settings changes. app.ts registers them, so the
// settings modal can open on the hosted shell before the editor loads.

import type { Trip } from "../trips.js";

export interface SettingsEditorHooks {
    regroupLoadedTrips: () => void;
    refreshTripSurfaces: (activeTrip: Trip | null) => void;
    flushPendingWrites: () => Promise<void>;
    resetOnboarding: () => void;
}

let hooks: SettingsEditorHooks | null = null;

export function setSettingsEditorHooks(next: SettingsEditorHooks): void {
    hooks = next;
}

export function settingsEditorHooks(): SettingsEditorHooks | null {
    return hooks;
}
