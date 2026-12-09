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

export async function uploadFile(
    file: File,
    kind: "original" | "export" | "sidecar",
    onProgress: (ratio: number) => void,
    batchId?: string,
): Promise<string> {
    if (!(await ensureStoragePathForUpload())) {
        throw new ApiError(409, "storage_path_required");
    }
    const open = await api<OpenUploads>("/api/uploads");
    const existing = open.uploads.find((row) => row.filename === file.name && row.byteSize === file.size);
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
    const received = new Set(existing?.receivedParts ?? []);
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
        const etag = await putPart(signed.url, blob, (loaded) => onProgress((sent + loaded) / file.size));
        await api(`/api/uploads/${created.uploadId}/parts`, {
            method: "POST",
            body: JSON.stringify({ partNumber: part, etag, size: blob.size }),
        });
        sent += blob.size;
        onProgress(sent / file.size);
    }
    await api(`/api/uploads/${created.uploadId}/complete`, { method: "POST", body: "{}" });
    return created.assetId;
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
        xhr.send(blob);
    });
}
