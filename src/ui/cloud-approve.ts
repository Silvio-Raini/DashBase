export interface CloudApproveRequest {
    startSec: number;
    endSec: number | null;
}

export type CloudApprove = (request: CloudApproveRequest) => Promise<void>;

/**
 * An approved cloud recording opened in the editor. Its download offers the
 * approved cut as stored ("original") or the local export options ("custom").
 */
export interface CloudDownload {
    original: () => void;
    /** Stored cut; null plays the whole recording. */
    cut: CloudApproveRequest | null;
    saveCut: (request: CloudApproveRequest) => Promise<void>;
}

export type CloudDownloadMode = "original" | "custom";

/** Visible range of an approved cloud recording, in original-file seconds. */
export interface CloudPlaybackWindow {
    startSec: number;
    endSec: number;
}

let current: CloudApprove | null = null;
let approveForm: ((host: HTMLElement) => void) | null = null;
let download: CloudDownload | null = null;
let downloadMode: CloudDownloadMode = "original";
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

export function setCloudPlaybackWindow(next: CloudPlaybackWindow | null): void {
    playbackWindow = next;
}

export function cloudPlaybackWindow(): CloudPlaybackWindow | null {
    return playbackWindow;
}
