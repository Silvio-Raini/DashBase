const BLOCKED_EXTENSIONS = new Set([
    ".exe",
    ".bat",
    ".cmd",
    ".com",
    ".js",
    ".mjs",
    ".cjs",
    ".html",
    ".htm",
    ".svg",
    ".dll",
    ".msi",
    ".ps1",
    ".sh",
]);

const EXTENSION_TYPES: Record<string, string> = {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".ts": "video/mp2t",
    ".m2ts": "video/mp2t",
    ".avi": "video/x-msvideo",
    ".hevc": "video/hevc",
    ".h264": "video/h264",
    ".gpx": "application/gpx+xml",
    ".csv": "text/csv",
    ".txt": "text/plain",
    ".dat": "application/octet-stream",
    ".nmea": "text/plain",
    ".srt": "application/x-subrip",
};

export function safeFilename(input: string): string | null {
    const base = input.replaceAll("\\", "/").split("/").pop() ?? "";
    let cleaned = "";
    for (const char of base) {
        const code = char.charCodeAt(0);
        if (code < 32 || code === 127) continue;
        cleaned += '<>:"|?*'.includes(char) ? "_" : char;
    }
    cleaned = cleaned.trim();
    if (!cleaned || cleaned === "." || cleaned === "..") return null;
    return cleaned.length > 180 ? cleaned.slice(-180) : cleaned;
}

export function extensionOf(filename: string): string {
    const dot = filename.lastIndexOf(".");
    if (dot <= 0) return "";
    return filename.slice(dot).toLowerCase();
}

/** Returns a stored content type, or null when the file is not a recording or GPS sidecar. */
export function acceptUpload(filename: string, contentType: string): string | null {
    const ext = extensionOf(filename);
    if (!ext || BLOCKED_EXTENSIONS.has(ext)) return null;
    const mapped = EXTENSION_TYPES[ext];
    if (!mapped) return null;
    const declared = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (declared === mapped || declared === "application/octet-stream" || declared.startsWith("video/")) return mapped;
    if (mapped.startsWith("text/") && declared.startsWith("text/")) return mapped;
    return null;
}

export function planParts(
    byteSize: number,
    preferred = 16 * 1024 * 1024,
): { partSize: number; partCount: number } | null {
    if (!Number.isInteger(byteSize) || byteSize <= 0) return null;
    let partSize = preferred;
    let partCount = Math.ceil(byteSize / partSize);
    while (partCount > 10000) {
        partSize *= 2;
        partCount = Math.ceil(byteSize / partSize);
    }
    return { partSize, partCount };
}

export function quotaAllows(used: number, incoming: number, quota: number): boolean {
    if (!Number.isFinite(used) || !Number.isFinite(incoming) || !Number.isFinite(quota)) return false;
    if (incoming <= 0 || quota < 0 || used < 0) return false;
    return used + incoming <= quota;
}

export function contentDisposition(filename: string, download: boolean): string {
    const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "");
    const star = encodeURIComponent(filename);
    return `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${star}`;
}
