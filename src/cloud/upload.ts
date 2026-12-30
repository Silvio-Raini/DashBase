import { ApiError, api } from "./api.js";
import { ensureStoragePathForUpload } from "./storage-path.js";

interface CreatedUpload {
    uploadId: string;
    assetId: string;
    partSize: number;
    partCount: number;
    filename: string;
}

interface OpenUploads {
    uploads: {
        uploadId: string;
        assetId: string;
        filename: string;
        byteSize: number;
        partSize: number;
        receivedParts: number[];
    }[];
}

const PART_ATTEMPTS = 4;

/** Open uploads in use. Two files of the same name and size must not share one. */
const claimedUploads = new Set<string>();

/** Tells the server which files of the batch are still queued, so a capture waits for them. */
export async function announceQueuedFiles(batchId: string, expected: readonly string[]): Promise<void> {
    await api(`/api/upload-batches/${encodeURIComponent(batchId)}`, {
        method: "PUT",
        body: JSON.stringify({ expected }),
    });
}

export async function uploadFile(
    file: File,
    kind: "original" | "export" | "sidecar",
    onProgress: (ratio: number) => void,
    batchId?: string,
    queuedFiles?: () => readonly string[],
): Promise<string> {
    if (!(await ensureStoragePathForUpload())) {
        throw new ApiError(409, "storage_path_required");
    }
    const open = await api<OpenUploads>("/api/uploads");
    const existing = open.uploads.find(
        (row) => row.filename === file.name && row.byteSize === file.size && !claimedUploads.has(row.uploadId),
    );
    if (existing) claimedUploads.add(existing.uploadId);
    const created = existing
        ? {
              uploadId: existing.uploadId,
              assetId: existing.assetId,
              partSize: existing.partSize,
              partCount: Math.ceil(file.size / existing.partSize),
              filename: existing.filename,
          }
        : await api<CreatedUpload>("/api/uploads", {
              method: "POST",
              body: JSON.stringify({
                  filename: file.name,
                  contentType: file.type || "application/octet-stream",
                  byteSize: file.size,
                  kind,
                  batchId,
              }),
          });
    claimedUploads.add(created.uploadId);
    try {
        return await sendUpload(file, created, existing?.receivedParts ?? [], onProgress, batchId, queuedFiles);
    } finally {
        claimedUploads.delete(created.uploadId);
    }
}

async function sendUpload(
    file: File,
    created: CreatedUpload,
    receivedParts: readonly number[],
    onProgress: (ratio: number) => void,
    batchId?: string,
    queuedFiles?: () => readonly string[],
): Promise<string> {
    const received = new Set(receivedParts);
    let sent = 0;
    for (let part = 1; part <= created.partCount; part += 1) {
        const start = (part - 1) * created.partSize;
        const blob = file.slice(start, Math.min(file.size, start + created.partSize));
        if (received.has(part)) {
            sent += blob.size;
            onProgress(sent / file.size);
            continue;
        }
        const signed = await api<{ url: string }>(`/api/uploads/${created.uploadId}/part-url`, {
            method: "POST",
            body: JSON.stringify({ partNumber: part }),
        });
        const etag = await putPartWithRetry(signed.url, blob, (loaded) => onProgress((sent + loaded) / file.size));
        await api(`/api/uploads/${created.uploadId}/parts`, {
            method: "POST",
            body: JSON.stringify({ partNumber: part, etag, size: blob.size }),
        });
        sent += blob.size;
        onProgress(sent / file.size);
    }
    const completion = batchId && queuedFiles ? { batchId, expected: queuedFiles() } : {};
    await api(`/api/uploads/${created.uploadId}/complete`, { method: "POST", body: JSON.stringify(completion) });
    return created.assetId;
}

async function putPartWithRetry(url: string, blob: Blob, onProgress: (loaded: number) => void): Promise<string> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < PART_ATTEMPTS; attempt += 1) {
        try {
            return await putPart(url, blob, onProgress);
        } catch (err) {
            lastError = err instanceof Error ? err : new Error("part upload failed");
            if (attempt + 1 >= PART_ATTEMPTS) break;
            await sleep(400 * 2 ** attempt);
        }
    }
    throw lastError ?? new Error("part upload failed");
}

function putPart(url: string, blob: Blob, onProgress: (loaded: number) => void): Promise<string> {
    if (url.startsWith("/")) {
        return putPartViaApi(url, blob, onProgress);
    }
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable) onProgress(event.loaded);
        };
        xhr.onload = () => {
            if (xhr.status < 200 || xhr.status >= 300) {
                reject(new Error(`part upload failed (${xhr.status})`));
                return;
            }
            resolve(xhr.getResponseHeader("ETag") ?? "");
        };
        xhr.onerror = () => reject(new Error("part upload failed"));
        xhr.ontimeout = () => reject(new Error("part upload failed"));
        xhr.send(blob);
    });
}

async function putPartViaApi(url: string, blob: Blob, onProgress: (loaded: number) => void): Promise<string> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        xhr.withCredentials = true;
        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable) onProgress(event.loaded);
        };
        xhr.onload = () => {
            if (xhr.status < 200 || xhr.status >= 300) {
                reject(new Error(`part upload failed (${xhr.status})`));
                return;
            }
            try {
                const body = JSON.parse(xhr.responseText || "{}") as { etag?: string };
                resolve(body.etag ?? xhr.getResponseHeader("ETag") ?? "");
            } catch {
                resolve(xhr.getResponseHeader("ETag") ?? "");
            }
        };
        xhr.onerror = () => reject(new Error("part upload failed"));
        xhr.ontimeout = () => reject(new Error("part upload failed"));
        xhr.send(blob);
    });
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
