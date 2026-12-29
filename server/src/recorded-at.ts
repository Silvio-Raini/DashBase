/**
 * Recording clock and camera channel from the dashcam filename.
 *
 * The browser editor uses the full `src/parsers/filename` techniques. The API
 * image only ships `server/`, so this module keeps a compact, throw-safe subset
 * that covers common OEM spellings (including `YYYY_MMDD_HHMMSS_F.MP4`).
 */

export type FilenameChannel = "front" | "rear" | "interior" | "side";

export async function recordingTimeFromFilename(filename: string): Promise<Date | null> {
    try {
        return parseRecordingTimeFromName(filename);
    } catch {
        return null;
    }
}

export function parseRecordingTimeFromName(filename: string): Date | null {
    const base = filename.split(/[/\\]/).pop() ?? filename;
    const stem = base.replace(/\.[^.]+$/i, "");

    // YYYY_MMDD_HHMMSS… (Viofo / Novatek family and close cousins)
    let match = stem.match(/(?:^|[^0-9])(\d{4})_(\d{4})_(\d{6})(?:[^0-9]|$)/);
    if (match) {
        const date = fromYmdHms(`${match[1]}${match[2]}`, match[3]!);
        if (date) return date;
    }

    // YYYYMMDD_HHMMSS or YYYYMMDD-HHMMSS
    match = stem.match(/(?:^|[^0-9])(\d{8})[_-](\d{6})(?:[^0-9]|$)/);
    if (match) {
        const date = fromYmdHms(match[1]!, match[2]!);
        if (date) return date;
    }

    // YYYY-MM-DD_HH_MM_SS / YYYY-MM-DD_HH-MM-SS
    match = stem.match(/(?:^|[^0-9])(\d{4})-(\d{2})-(\d{2})[_-](\d{2})[_-](\d{2})[_-](\d{2})(?:[^0-9]|$)/);
    if (match) {
        const date = fromParts(
            Number(match[1]),
            Number(match[2]),
            Number(match[3]),
            Number(match[4]),
            Number(match[5]),
            Number(match[6]),
        );
        if (date) return date;
    }

    // Embedded YYYYMMDDHHMMSS (14 digits)
    match = stem.match(/(?:^|[^0-9])(\d{14})(?:[^0-9]|$)/);
    if (match) {
        const token = match[1]!;
        const date = fromYmdHms(token.slice(0, 8), token.slice(8));
        if (date) return date;
    }

    return null;
}

/** Camera mount letter from common OEM filenames (`…_F.MP4`, `…_R.MP4`, …). */
export function channelFromFilename(filename: string): FilenameChannel | null {
    try {
        return parseChannelFromName(filename);
    } catch {
        return null;
    }
}

export function parseChannelFromName(filename: string): FilenameChannel | null {
    const base = filename.split(/[/\\]/).pop() ?? filename;
    // Viofo / Novatek: YYYY_MMDD_HHMMSS_[seq][P|E]F.mp4
    let match = base.match(/^(\d{4})_(\d{4})_(\d{6})_(\d+)?([PE]?)([A-Z])\.(mp4|mov)$/i);
    if (match) return mnemonicChannel(match[6]!);
    // Compact YYYYMMDD_HHMMSS_F
    match = base.match(/^(\d{8})[_-](\d{6})[_-]([A-Z])\.(mp4|mov)$/i);
    if (match) return mnemonicChannel(match[3]!);
    return null;
}

/**
 * Shared prefix of a multi-channel capture (`2024_0613_124039_` for
 * `2024_0613_124039_F.MP4` / `_R.MP4`). Null when the name is not that shape.
 */
export function captureStemFromFilename(filename: string): string | null {
    try {
        const base = filename.split(/[/\\]/).pop() ?? filename;
        const match = base.match(/^((\d{4})_(\d{4})_(\d{6})_(\d+)?([PE]?))([A-Z])\.(mp4|mov)$/i);
        return match ? match[1]!.toLowerCase() : null;
    } catch {
        return null;
    }
}

function mnemonicChannel(letter: string): FilenameChannel {
    switch (letter.toUpperCase()) {
        case "F":
            return "front";
        case "R":
        case "B":
            return "rear";
        case "I":
            return "interior";
        case "C":
            return "interior";
        default:
            // T (telephoto) and unknown letters share the free "side" slot.
            return "side";
    }
}

function fromYmdHms(ymd: string, hms: string): Date | null {
    if (ymd.length !== 8 || hms.length !== 6) return null;
    return fromParts(
        Number(ymd.slice(0, 4)),
        Number(ymd.slice(4, 6)),
        Number(ymd.slice(6, 8)),
        Number(hms.slice(0, 2)),
        Number(hms.slice(2, 4)),
        Number(hms.slice(4, 6)),
    );
}

function fromParts(y: number, mo: number, d: number, h: number, mi: number, s: number): Date | null {
    if (!Number.isFinite(y) || y < 1995 || y > 2100) return null;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
    const ms = Date.UTC(y, mo - 1, d, h, mi, s);
    const date = new Date(ms);
    if (
        date.getUTCFullYear() !== y ||
        date.getUTCMonth() !== mo - 1 ||
        date.getUTCDate() !== d ||
        date.getUTCHours() !== h ||
        date.getUTCMinutes() !== mi ||
        date.getUTCSeconds() !== s
    ) {
        return null;
    }
    return date;
}
