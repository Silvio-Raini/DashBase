import type { I18nKey } from "../i18n/keys.js";

export interface CloudApproveRequest {
    startSec: number;
    endSec: number | null;
}

export type CloudApprove = (request: CloudApproveRequest) => Promise<void>;

/**
 * An approved cloud recording opened in the editor. Re-cut saves a new stored
 * range. Download offers that stored cut ("original") or the local export
 * options ("custom").
 */
export interface CloudDownload {
    original: () => void;
    /** Stored cut; null plays the whole recording. */
    cut: CloudApproveRequest | null;
    saveCut: (request: CloudApproveRequest) => Promise<void>;
}

export type CloudDownloadMode = "original" | "custom";

/** What the shared export panel is doing for the open recording. */
export type CloudPanelPurpose = "export" | "approve" | "retrim" | "download";

/** Visible range of an approved cloud recording, in original-file seconds. */
export interface CloudPlaybackWindow {
    startSec: number;
    endSec: number;
}

let current: CloudApprove | null = null;
let approveForm: ((host: HTMLElement) => void) | null = null;
let download: CloudDownload | null = null;
let downloadMode: CloudDownloadMode = "original";
/** True only while the user is in the download flow for an approved clip. */
let downloadIntent = false;
let playbackWindow: CloudPlaybackWindow | null = null;

/** Pending recordings: the panel shows `renderForm` instead of export options. */
export function setCloudApprove(
    handler: CloudApprove | null,
    renderForm: ((host: HTMLElement) => void) | null = null,
): void {
    current = handler;
    approveForm = handler ? renderForm : null;
}

export function cloudApprove(): CloudApprove | null {
    return current;
}

export function cloudApproveForm(): ((host: HTMLElement) => void) | null {
    return approveForm;
}

export function setCloudDownload(next: CloudDownload | null, mode: CloudDownloadMode = "original"): void {
    download = next;
    downloadMode = mode;
    if (!next) downloadIntent = false;
}

export function cloudDownload(): CloudDownload | null {
    return download;
}

export function cloudDownloadMode(): CloudDownloadMode {
    return downloadMode;
}

export function setCloudDownloadMode(mode: CloudDownloadMode): void {
    downloadMode = mode;
}

/** Marks whether the open approved clip is in the download flow. */
export function setCloudDownloadIntent(active: boolean): void {
    downloadIntent = Boolean(download) && active;
}

export function cloudDownloadIntent(): boolean {
    return Boolean(download) && downloadIntent;
}

/**
 * Shared panel purpose for approve, re-cut, and download. Call sites read this
 * instead of branching on approve vs download vs re-trim themselves.
 */
export function cloudPanelPurpose(): CloudPanelPurpose {
    if (current) return "approve";
    if (!download) return "export";
    return downloadIntent ? "download" : "retrim";
}

/** Approve, re-cut, and an original download hide the encode options. */
export function cloudPanelIsSimple(purpose: CloudPanelPurpose = cloudPanelPurpose()): boolean {
    return purpose === "approve" || purpose === "retrim" || (purpose === "download" && downloadMode === "original");
}

/** Original/Custom belongs only to the download flow. */
export function cloudShowsDownloadSwitch(purpose: CloudPanelPurpose = cloudPanelPurpose()): boolean {
    return purpose === "download";
}

/** Player-bar primary action: approve, re-cut, or local save. */
export function cloudPlayerActionKey(): I18nKey {
    const purpose = cloudPanelPurpose();
    if (purpose === "approve") return "export.approve";
    if (purpose === "retrim" || purpose === "download") return "export.retrim";
    return "player.export.label";
}

export function cloudPanelTitleKey(): I18nKey {
    const purpose = cloudPanelPurpose();
    if (purpose === "approve") return "export.approve";
    if (purpose === "download") return "export.download";
    if (purpose === "retrim") return "export.retrim";
    return "export.title";
}

/** Compact player download is offered only for an approved library clip. */
export function cloudShowsPlayerDownload(): boolean {
    return Boolean(download);
}

export function setCloudPlaybackWindow(next: CloudPlaybackWindow | null): void {
    playbackWindow = next;
}

export function cloudPlaybackWindow(): CloudPlaybackWindow | null {
    return playbackWindow;
}
