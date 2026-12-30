import { mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "./deps.js";
import { extractStoredTelemetry, recheckStoredTelemetry } from "./gps-file.js";
import { createFsStorage, type FsObjectStorage } from "./storage/fs.js";
import type { ObjectStorage } from "./storage/s3.js";
import { migrateObjectStorage } from "./storage-path.js";
import type { AssetRow } from "./store/types.js";

const FIXTURES = new URL("../../tests/testdata/", import.meta.url);
const EMBEDDED = "gopro-gpmf/hero5-trimmed.mp4";
const PLAIN = "no-gps-h264/clip-no-gps.mp4";
const KEY = "users/u1/assets/a1/stored";
const ASSET = { id: "a1", storageKey: KEY, filename: "GX010001.MP4" } as AssetRow;
const CHANGED = "stored file changed while reading gps";

// The first read loads the GPS extractors.
vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let root: string;
let temp: string;
let storage: FsObjectStorage;
let deps: Deps;

const fixture = (name: string) => readFile(new URL(name, FIXTURES));
const storedPath = () => path.join(root, "objects", ...KEY.split("/"));

beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "dashbase-gps-file-"));
    root = path.join(dir, "store");
    temp = path.join(dir, "temp");
    await mkdir(temp);
    for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, temp);
    storage = createFsStorage(async () => root);
    deps = { storage } as unknown as Deps;
    await storage.put(KEY, await fixture(EMBEDDED), "video/mp4");
});

afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
});

/** Storage whose objects have no local path, like the S3 adapter. */
function remote(localPath?: ObjectStorage["localPath"]): Deps {
    const { localPath: _, ...rest } = storage;
    return { storage: localPath ? { ...rest, localPath } : rest } as unknown as Deps;
}

/** Runs `change` after the file was read and before it is checked again. */
function changeDuringRead(change: () => Promise<void>): void {
    const localPath = storage.localPath!.bind(storage);
    let calls = 0;
    storage.localPath = async (key) => {
        calls += 1;
        if (calls === 2) await change();
        return localPath(key);
    };
}

describe("extractStoredTelemetry on local storage", () => {
    it("reads the stored file in place and leaves it untouched", async () => {
        const expected = await extractStoredTelemetry(remote(), ASSET);
        expect(expected.points.length).toBeGreaterThan(0);
        const open = vi.spyOn(storage, "open");
        await rm(temp, { recursive: true });

        expect(await extractStoredTelemetry(deps, ASSET)).toEqual(expected);
        expect(open).not.toHaveBeenCalled();
        expect(await readFile(storedPath())).toEqual(await fixture(EMBEDDED));
    });

    it("returns nothing for a missing object", async () => {
        await storage.delete(KEY);
        expect(await extractStoredTelemetry(deps, ASSET)).toEqual({ points: [], events: [] });
    });

    it("fails when the file is deleted during the read", async () => {
        await storage.put(KEY, await fixture(PLAIN), "video/mp4");
        changeDuringRead(() => storage.delete(KEY));
        await expect(extractStoredTelemetry(deps, ASSET)).rejects.toThrow(CHANGED);
    });

    it("fails when the storage moves during the read", async () => {
        changeDuringRead(async () => {
            const next = path.join(dir, "moved");
            await migrateObjectStorage(root, next);
            root = next;
        });
        await expect(extractStoredTelemetry(deps, ASSET)).rejects.toThrow(CHANGED);
        expect((await extractStoredTelemetry(deps, ASSET)).points.length).toBeGreaterThan(0);
    });

    it("fails when the path changes even though the old file remains", async () => {
        changeDuringRead(async () => {
            root = path.join(dir, "other");
        });
        await expect(extractStoredTelemetry(deps, ASSET)).rejects.toThrow(CHANGED);
    });

    it("fails when the file is modified during the read", async () => {
        changeDuringRead(() => utimes(storedPath(), new Date(0), new Date(1_000_000)));
        await expect(extractStoredTelemetry(deps, ASSET)).rejects.toThrow(CHANGED);
    });

    it("fails when another file takes its place during the read", async () => {
        changeDuringRead(async () => {
            const next = `${storedPath()}.next`;
            await writeFile(next, await fixture(EMBEDDED));
            await rename(next, storedPath());
        });
        await expect(extractStoredTelemetry(deps, ASSET)).rejects.toThrow(CHANGED);
    });
});

describe("extractStoredTelemetry on storage without a local path", () => {
    it.each([
        ["no localPath", undefined],
        ["a null localPath", async () => null],
    ])("reads a temporary copy and removes it with %s", async (_, localPath) => {
        const bag = remote(localPath);
        let copies: string[] = [];
        const open = bag.storage.open.bind(bag.storage);
        bag.storage.open = async (key, range) => {
            copies = await readdir(temp);
            return open(key, range);
        };
        expect((await extractStoredTelemetry(bag, ASSET)).points.length).toBeGreaterThan(0);
        expect(copies).toEqual([expect.stringMatching(/^dashbase-gps-/)]);
        expect(await readdir(temp)).toEqual([]);
    });

    it("removes the copy when the download fails", async () => {
        const bag = remote();
        bag.storage.open = async () => ({
            body: new ReadableStream({
                start(controller) {
                    controller.error(new Error("download broke"));
                },
            }),
            contentLength: 1,
            status: 200,
        });
        await expect(extractStoredTelemetry(bag, ASSET)).rejects.toThrow("download broke");
        expect(await readdir(temp)).toEqual([]);
    });
});

describe("recheckStoredTelemetry", () => {
    const NOTHING = { points: [], events: [] };

    beforeEach(async () => {
        await storage.put(KEY, await fixture(PLAIN), "video/mp4");
    });

    /** Only a full read asks storage for the object's head. */
    const watchReads = () => vi.spyOn(storage, "head");

    it("does not read an unchanged file without GPS again", async () => {
        await extractStoredTelemetry(deps, ASSET);
        const reads = watchReads();
        expect(await recheckStoredTelemetry(deps, ASSET)).toEqual(NOTHING);
        expect(reads).not.toHaveBeenCalled();
        await extractStoredTelemetry(deps, ASSET);
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it("reads a file that was not read before", async () => {
        const reads = watchReads();
        expect(await recheckStoredTelemetry(deps, ASSET)).toEqual(NOTHING);
        expect(await recheckStoredTelemetry(deps, ASSET)).toEqual(NOTHING);
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it("reads a changed file again", async () => {
        await extractStoredTelemetry(deps, ASSET);
        await storage.put(KEY, await fixture(EMBEDDED), "video/mp4");
        expect((await recheckStoredTelemetry(deps, ASSET)).points.length).toBeGreaterThan(0);
    });

    it("reads again under another filename and in another storage", async () => {
        await extractStoredTelemetry(deps, ASSET);
        const reads = watchReads();
        await recheckStoredTelemetry(deps, { ...ASSET, filename: "other.mp4" });
        expect(reads).toHaveBeenCalledTimes(1);

        const restarted = { storage: { ...storage } } as unknown as Deps;
        await recheckStoredTelemetry(restarted, { ...ASSET, filename: "other.mp4" });
        expect(reads).toHaveBeenCalledTimes(2);
    });

    it("reads a file with GPS every time", async () => {
        await storage.put(KEY, await fixture(EMBEDDED), "video/mp4");
        const first = await extractStoredTelemetry(deps, ASSET);
        const reads = watchReads();
        expect(await recheckStoredTelemetry(deps, ASSET)).toEqual(first);
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it("does not remember a failed read", async () => {
        changeDuringRead(() => utimes(storedPath(), new Date(0), new Date(1_000_000)));
        await expect(extractStoredTelemetry(deps, ASSET)).rejects.toThrow(CHANGED);
        const reads = watchReads();
        await recheckStoredTelemetry(deps, ASSET);
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it("returns nothing for a file deleted since", async () => {
        await extractStoredTelemetry(deps, ASSET);
        await storage.delete(KEY);
        const reads = watchReads();
        expect(await recheckStoredTelemetry(deps, ASSET)).toEqual(NOTHING);
        expect(reads).toHaveBeenCalledTimes(1);
    });
});
