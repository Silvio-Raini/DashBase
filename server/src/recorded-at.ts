/**
 * Recording clock from the dashcam filename.
 *
 * The browser editor uses the full `src/parsers/filename` techniques. The API
 * image only ships `server/`, so this module keeps a compact, throw-safe subset
 * that covers common OEM spellings (including `YYYY_MMDD_HHMMSS_F.MP4`).
 */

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
    match = stem.match(
        /(?:^|[^0-9])(\d{4})-(\d{2})-(\d{2})[_-](\d{2})[_-](\d{2})[_-](\d{2})(?:[^0-9]|$)/,
    );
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
