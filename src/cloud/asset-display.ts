import { matchFilenameTime } from "../parsers/filename/index.js";
import { cloudLang } from "./copy.js";

export interface Asset {
    id: string;
    filename: string;
    status: "uploading" | "processing" | "ready" | "failed";
    byteSize: number;
    contentType: string;
    recordedAt: string | null;
    createdAt?: string;
    channel: string | null;
    hasGps: boolean;
    hasPoster: boolean;
    tripId: string | null;
    error: string | null;
    durationSec: number | null;
    description?: string;
    reviewStatus?: "pending" | "approved";
    kind?: string;
    overlay?: { trimStartSec?: number; trimEndSec?: number | null } | null;
}

/** Library day groups use the recording clock, never the upload time. */
export function recordingDate(asset: Asset): Date | null {
    if (asset.recordedAt) {
        const parsed = new Date(asset.recordedAt);
        if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    const fromName = matchFilenameTime({
        file: new File([], asset.filename),
        relativePath: asset.filename,
    }).value;
    return fromName;
}

/** Library cards use the first paragraph of description as the title. */
export function libraryTitle(description: string | null | undefined): string {
    const text = description?.trim() ?? "";
    if (!text) return "";
    const split = text.indexOf("\n\n");
    return (split >= 0 ? text.slice(0, split) : text).trim();
}

export function formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function formatRecordedAt(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(cloudLang() === "de" ? "de-DE" : "en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
    }).format(date);
}
