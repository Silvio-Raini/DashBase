import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
// objects live under <panel-path>/objects/…
import path from "node:path";
import { Readable } from "node:stream";
import type { ObjectStorage, OpenedObject } from "./s3.js";

interface MultipartState {
    key: string;
    contentType: string;
    parts: Map<number, { etag: string; size: number; file: string }>;
}

export type FsObjectStorage = ObjectStorage & {
    writePart(uploadId: string, partNumber: number, body: Uint8Array): Promise<{ etag: string; size: number }>;
};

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
        async writePart(uploadId, partNumber, body) {
            const base = await root();
            const state = await loadMultipart(base, uploadId, multiparts);
            const dir = multipartDir(base, uploadId);
            await mkdir(dir, { recursive: true });
            const file = path.join(dir, `part-${partNumber}`);
            await writeFile(file, body);
            const etag = `"${createHash("md5").update(body).digest("hex")}"`;
            await writeFile(`${file}.etag`, etag, "utf8");
            state.parts.set(partNumber, { etag, size: body.byteLength, file });
            multiparts.set(uploadId, state);
            return { etag, size: body.byteLength };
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
            let first = true;
            for (const part of ordered) {
                const meta = state.parts.get(part.partNumber);
                if (!meta) throw new Error("missing multipart part");
                const bytes = await readFile(meta.file);
                if (first) {
                    await writeFile(target, bytes);
                    first = false;
                } else {
                    await appendFile(target, bytes);
                }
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
            const stream = createReadStream(objectPath(await root(), key));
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
