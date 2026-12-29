// Export button in the player bar: enabled/disabled state and tooltip.
// Owns the "export in progress" flag, set externally via the onInProgress
// hook in export-panel.ts. The click handler that toggles export-mode is
// wired in export-panel.ts (openOrCloseExportMode). A compact download
// control sits beside it for approved library clips.

import { t } from "../i18n/index.js";
import { cloudPlayerActionKey, cloudShowsPlayerDownload } from "./cloud-approve.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { withShortcutHint } from "./shortcut-hint.js";

let exportInProgress = false;

/** External hook: marks that a background export has started/finished. */
export function setExportInProgress(v: boolean): void {
    exportInProgress = v;
    syncExportButton();
}

/** Visible name of the player-bar export button for the open recording. */
export function exportButtonLabel(): string {
    return t(cloudPlayerActionKey());
}

/**
 * Syncs the Export button: disabled state, tooltip, and label. Disabled when no
 * trip is loaded or an export is in progress. A pending cloud clip says
 * Approve; an approved one says Re-cut, with download as a small neighbor.
 * On mobile the same button lives in the player bar and overflows into the
 * kebab last (player-bar-overflow.ts).
 */
export function syncExportButton(): void {
    const btn = dom.exportBtn;
    if (!btn) return;
    const hasActive = state.active !== null;
    const disabled = !hasActive || exportInProgress;
    btn.disabled = disabled;
    const label = exportButtonLabel();
    btn.title = withShortcutHint(label, "E");
    btn.setAttribute("aria-label", label);
    const text = btn.querySelector(".player-export-btn__label");
    if (text) text.textContent = label;
    syncPlayerDownloadButton(hasActive, disabled);
}

function syncPlayerDownloadButton(hasActive: boolean, disabled: boolean): void {
    const btn = document.getElementById("player-download") as HTMLButtonElement | null;
    if (!btn) return;
    const offered = cloudShowsPlayerDownload();
    btn.hidden = !offered;
    btn.disabled = !offered || !hasActive || disabled;
    const label = t("export.download");
    btn.title = label;
    btn.setAttribute("aria-label", label);
}
