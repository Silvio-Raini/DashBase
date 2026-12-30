import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFsStorage, type FsObjectStorage } from "./fs.js";

const KEY = "users/u1/assets/a1/clip.mp4";

let dir: string;
let storage: FsObjectStorage;

beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "dashbase-fs-"));
    storage = createFsStorage(async () => dir);
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

function pattern(size: number, seed: number): Buffer {
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed) % 251;
    return bytes;
}

async function* chunks(bytes: Buffer, size = 70_000): AsyncGenerator<Uint8Array> {
    for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
}

const digest = (algorithm: string, bytes: Buffer) => createHash(algorithm).update(bytes).digest("hex");

describe("file storage uploads", () => {
    it("streams parts to disk and joins them in order", async () => {
        const first = pattern(2_500_000, 1);
        const second = pattern(300_000, 2);
        const { uploadId } = await storage.createMultipart(KEY, "video/mp4");
        const b = await storage.writePart(uploadId, 2, chunks(second), second.length);
        const a = await storage.writePart(uploadId, 1, chunks(first, 1_500_000), first.length);
        expect(a).toEqual({ etag: `"${digest("md5", first)}"`, size: first.length });

        // A restarted server finds the parts on disk.
        const restarted = createFsStorage(async () => dir);
        await restarted.completeMultipart(KEY, uploadId, [
            { partNumber: 2, etag: b!.etag },
            { partNumber: 1, etag: a!.etag },
        ]);
        const whole = Buffer.concat([first, second]);
        expect((await readFile(path.join(dir, "objects", KEY))).equals(whole)).toBe(true);
        expect(await restarted.sha256(KEY)).toBe(digest("sha256", whole));
        expect(await readdir(path.join(dir, ".multipart"))).toEqual([]);
    });

    it("keeps the earlier part when a new transfer breaks or is too long", async () => {
        const bytes = pattern(200_000, 3);
        const { uploadId } = await storage.createMultipart(KEY, "video/mp4");
        const written = await storage.writePart(uploadId, 1, chunks(bytes), bytes.length);
        async function* broken(): AsyncGenerator<Uint8Array> {
            yield pattern(1_200_000, 4);
            throw new Error("connection lost");
        }
        await expect(storage.writePart(uploadId, 1, broken(), 5_000_000)).rejects.toThrow("connection lost");
        expect(await storage.writePart(uploadId, 1, chunks(pattern(200_001, 5)), bytes.length)).toBeNull();

        const partDir = path.join(dir, ".multipart", uploadId);
        expect((await readdir(partDir)).sort()).toEqual(["meta.json", "part-1", "part-1.etag"]);
        expect((await readFile(path.join(partDir, "part-1"))).equals(bytes)).toBe(true);
        expect(await storage.listRemoteParts(KEY, uploadId)).toEqual([{ partNumber: 1, ...written }]);
    });
});
