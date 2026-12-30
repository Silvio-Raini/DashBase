import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
    copyFile,
    type FileHandle,
    mkdir,
    open,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
// objects live under <panel-path>/objects/…
import path from "node:path";
import { Readable } from "node:stream";
import type { ObjectStorage, OpenedObject } from "./s3.js";

interface MultipartState {
    key: string;
    contentType: string;
    parts: Map<number, { etag: string; size: number; file: string }>;
}

interface WrittenPart {
    etag: string;
    size: number;
}

export type FsObjectStorage = ObjectStorage & {
    /**
     * Streams a part to disk. Resolves to null and keeps any earlier copy of
     * the part when the body is longer than `maxBytes`.
     */
    writePart(
        uploadId: string,
        partNumber: number,
        body: AsyncIterable<Uint8Array>,
        maxBytes: number,
    ): Promise<WrittenPart | null>;
};

/** Bytes held in memory per running upload while parts are written, joined or hashed. */
const IO_CHUNK_BYTES = 1024 * 1024;

async function writeAll(handle: FileHandle, bytes: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < bytes.byteLength) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset);
        offset += bytesWritten;
    }
}

/** Copies a request body into a file. Null when it exceeds `maxBytes`; the rest is then discarded. */
async function streamToFile(
    file: string,
    body: AsyncIterable<Uint8Array>,
    maxBytes: number,
): Promise<WrittenPart | null> {
    const handle = await open(file, "w");
    try {
        const hash = createHash("md5");
        const buffer = Buffer.allocUnsafe(IO_CHUNK_BYTES);
        let filled = 0;
        let size = 0;
        const flush = async () => {
            if (filled === 0) return;
            const bytes = buffer.subarray(0, filled);
            hash.update(bytes);
            await writeAll(handle, bytes);
            filled = 0;
        };
        for await (const chunk of body) {
            size += chunk.byteLength;
            // Reading on keeps the connection usable for the error response.
            if (size > maxBytes) continue;
            let offset = 0;
            while (offset < chunk.byteLength) {
                const count = Math.min(chunk.byteLength - offset, IO_CHUNK_BYTES - filled);
                buffer.set(chunk.subarray(offset, offset + count), filled);
                filled += count;
                offset += count;
                if (filled === IO_CHUNK_BYTES) await flush();
            }
        }
        if (size > maxBytes) return null;
        await flush();
        return { etag: `"${hash.digest("hex")}"`, size };
    } finally {
        await handle.close();
    }
}

/** Stores objects under the host directory chosen in the web panel. */
export function createFsStorage(getRoot: () => Promise<string | null>): FsObjectStorage {
    const multiparts = new Map<string, MultipartState>();

    async function root(): Promise<string> {
        const base = await getRoot();
        if (!base) throw new Error("storage_path_required");
        return base;
    }

    function objectPath(base: string, key: string): string {
        const objectsRoot = path.resolve(base, "objects");
        const resolved = path.resolve(objectsRoot, ...key.split("/").filter(Boolean));
        if (!resolved.startsWith(objectsRoot + path.sep) && resolved !== objectsRoot) {
            throw new Error("invalid_storage_key");
        }
        return resolved;
    }

    function multipartDir(base: string, uploadId: string): string {
        return path.join(base, ".multipart", uploadId);
    }

    return {
        async ensureBucket() {},
        async createMultipart(key, contentType) {
            const base = await root();
            const uploadId = randomUUID();
            const dir = multipartDir(base, uploadId);
            await mkdir(dir, { recursive: true });
            multiparts.set(uploadId, { key, contentType, parts: new Map() });
            await writeFile(path.join(dir, "meta.json"), JSON.stringify({ key, contentType }), "utf8");
            return { uploadId };
        },
        async presignPart(_key, uploadId, partNumber) {
            return `fs://${uploadId}/${partNumber}`;
        },
        async writePart(uploadId, partNumber, body, maxBytes) {
            const base = await root();
            const state = await loadMultipart(base, uploadId, multiparts);
            const dir = multipartDir(base, uploadId);
            await mkdir(dir, { recursive: true });
            const file = path.join(dir, `part-${partNumber}`);
            // A broken or overlapping transfer must not leave half a part behind.
            const incoming = path.join(dir, `incoming-${partNumber}-${randomUUID()}`);
            try {
                const written = await streamToFile(incoming, body, maxBytes);
                if (!written) return null;
                await rm(`${file}.etag`, { force: true });
                await rename(incoming, file);
                await writeFile(`${file}.etag`, written.etag, "utf8");
                state.parts.set(partNumber, { ...written, file });
                multiparts.set(uploadId, state);
                return written;
            } finally {
                await rm(incoming, { force: true });
            }
        },
        async listRemoteParts(_key, uploadId) {
            const base = await root();
            const state = await loadMultipart(base, uploadId, multiparts);
            return [...state.parts.entries()]
                .map(([partNumber, part]) => ({ partNumber, etag: part.etag, size: part.size }))
                .sort((a, b) => a.partNumber - b.partNumber);
        },
        async completeMultipart(key, uploadId, parts) {
            const base = await root();
            const state = await loadMultipart(base, uploadId, multiparts);
            const ordered = parts.slice().sort((a, b) => a.partNumber - b.partNumber);
            const target = objectPath(base, key);
            await mkdir(path.dirname(target), { recursive: true });
            const files = ordered.map((part) => {
                const meta = state.parts.get(part.partNumber);
                if (!meta) throw new Error("missing multipart part");
                return meta.file;
            });
            const handle = await open(target, "w");
            try {
                const buffer = Buffer.allocUnsafe(IO_CHUNK_BYTES);
                for (const file of files) {
                    const source = await open(file, "r");
                    try {
                        for (;;) {
                            const { bytesRead } = await source.read(buffer, 0, IO_CHUNK_BYTES, null);
                            if (bytesRead === 0) break;
                            await writeAll(handle, buffer.subarray(0, bytesRead));
                        }
                    } finally {
                        await source.close();
                    }
                }
            } finally {
                await handle.close();
            }
            await rm(multipartDir(base, uploadId), { recursive: true, force: true });
            multiparts.delete(uploadId);
        },
        async abortMultipart(_key, uploadId) {
            const base = await root();
            multiparts.delete(uploadId);
            await rm(multipartDir(base, uploadId), { recursive: true, force: true });
        },
        async head(key) {
            try {
                const info = await stat(objectPath(await root(), key));
                return { size: info.size };
            } catch {
                return null;
            }
        },
        async sha256(key) {
            const hash = createHash("sha256");
            const stream = createReadStream(objectPath(await root(), key), { highWaterMark: IO_CHUNK_BYTES });
            for await (const chunk of stream) hash.update(chunk as Buffer);
            return hash.digest("hex");
        },
        async delete(key) {
            try {
                await rm(objectPath(await root(), key), { force: true });
            } catch {
                // ignore
            }
        },
        async copy(from, to) {
            const base = await root();
            const target = objectPath(base, to);
            await mkdir(path.dirname(target), { recursive: true });
            await copyFile(objectPath(base, from), target);
        },
        async put(key, body) {
            const target = objectPath(await root(), key);
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, body);
        },
        async presignGet(key) {
            return `/api/storage-objects/${encodeURIComponent(key)}`;
        },
        async localPath(key) {
            return objectPath(await root(), key);
        },
        async open(key, range): Promise<OpenedObject> {
            const file = objectPath(await root(), key);
            const info = await stat(file);
            const size = info.size;
            if (!range) {
                const node = createReadStream(file);
                return {
                    body: Readable.toWeb(node) as ReadableStream,
                    contentLength: size,
                    status: 200,
                };
            }
            const match = /^bytes=(\d+)-(\d+)?$/.exec(range);
            if (!match) throw new Error("invalid range");
            const start = Number(match[1]);
            const end = match[2] != null ? Number(match[2]) : size - 1;
            const node = createReadStream(file, { start, end });
            return {
                body: Readable.toWeb(node) as ReadableStream,
                contentLength: end - start + 1,
                contentRange: `bytes ${start}-${end}/${size}`,
                status: 206,
            };
        },
    };
}

async function loadMultipart(
    base: string,
    uploadId: string,
    cache: Map<string, MultipartState>,
): Promise<MultipartState> {
    const cached = cache.get(uploadId);
    if (cached) return cached;
    const dir = path.join(base, ".multipart", uploadId);
    const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8")) as {
        key: string;
        contentType: string;
    };
    const parts = new Map<number, { etag: string; size: number; file: string }>();
    for (const name of await readdir(dir)) {
        const match = /^part-(\d+)$/.exec(name);
        if (!match) continue;
        const file = path.join(dir, name);
        const info = await stat(file);
        // Prefer the sidecar written with each part so resume does not re-hash gigabytes.
        let etag: string;
        try {
            etag = (await readFile(`${file}.etag`, "utf8")).trim();
        } catch {
            const hash = createHash("md5");
            const stream = createReadStream(file);
            for await (const chunk of stream) hash.update(chunk as Buffer);
            etag = `"${hash.digest("hex")}"`;
            await writeFile(`${file}.etag`, etag, "utf8");
        }
        if (!etag) throw new Error("missing multipart etag");
        parts.set(Number(match[1]), { etag, size: info.size, file });
    }
    const state = { key: meta.key, contentType: meta.contentType, parts };
    cache.set(uploadId, state);
    return state;
}

export function isFsStorage(storage: ObjectStorage): storage is FsObjectStorage {
    return typeof (storage as FsObjectStorage).writePart === "function";
}
