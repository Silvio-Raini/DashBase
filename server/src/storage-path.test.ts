import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    createStoragePathConfig,
    defaultStoragePath,
    migrateObjectStorage,
    validateStoragePath,
} from "./storage-path.js";

describe("storage path", () => {
    it("seeds a local default folder when none is stored", async () => {
        const root = await mkdtemp(path.join(tmpdir(), "dashbase-default-"));
        let stored: string | null = null;
        const config = createStoragePathConfig({
            load: async () => stored,
            save: async (absolutePath) => {
                stored = absolutePath;
            },
            defaultPath: () => path.join(root, "dashbase-objects"),
        });
        const seeded = await config.ensureSeeded();
        expect(seeded).toBe(path.join(root, "dashbase-objects"));
        expect(stored).toBe(seeded);
        expect(await config.ensureReady()).toBeNull();
    });

    it("accepts checks that run at the same time", async () => {
        const root = await mkdtemp(path.join(tmpdir(), "dashbase-probe-"));
        // Staggered starts let one check clean up while another is still probing.
        const checks = Array.from({ length: 40 }, async (_, index) => {
            for (let turn = 0; turn < index; turn += 1) await new Promise((resolve) => setImmediate(resolve));
            await validateStoragePath(root);
        });
        await Promise.all(checks);
        expect(await readdir(root)).toEqual([]);
    });

    it("can disable the default for strict installs", async () => {
        const config = createStoragePathConfig({
            load: async () => null,
            save: async () => {},
            seedDefault: false,
            validate: async () => {},
        });
        expect(await config.ensureSeeded()).toBeNull();
        expect(await config.ensureReady()).toBe("storage_path_required");
    });

    it("rejects an empty path", async () => {
        const config = createStoragePathConfig({
            load: async () => null,
            save: async () => {},
            seedDefault: false,
            validate: async () => {},
        });
        await expect(config.set("   ")).rejects.toThrow("invalid_storage_path");
    });

    it("accepts a writable directory and persists through save()", async () => {
        const dir = await mkdtemp(path.join(tmpdir(), "dashbase-storage-"));
        let stored: string | null = null;
        const config = createStoragePathConfig({
            load: async () => stored,
            save: async (absolutePath) => {
                stored = absolutePath;
            },
            seedDefault: false,
        });
        const saved = await config.set(dir);
        expect(saved.path).toBe(path.resolve(dir));
        expect(saved.migrated).toBe(false);
        expect(await config.get()).toBe(path.resolve(dir));
        expect(await config.ensureReady()).toBeNull();
    });

    it("moves objects when the storage path changes", async () => {
        const from = await mkdtemp(path.join(tmpdir(), "dashbase-from-"));
        const to = await mkdtemp(path.join(tmpdir(), "dashbase-to-"));
        await mkdir(path.join(from, "objects", "user"), { recursive: true });
        await writeFile(path.join(from, "objects", "user", "clip.bin"), "video-bytes");
        let stored: string | null = from;
        const config = createStoragePathConfig({
            load: async () => stored,
            save: async (absolutePath) => {
                stored = absolutePath;
            },
            seedDefault: false,
        });
        const changed = await config.set(to);
        expect(changed.path).toBe(path.resolve(to));
        expect(changed.migrated).toBe(true);
        expect(await readFile(path.join(to, "objects", "user", "clip.bin"), "utf8")).toBe("video-bytes");
        await expect(readFile(path.join(from, "objects", "user", "clip.bin"), "utf8")).rejects.toThrow();
    });

    it("rejects nested storage roots", async () => {
        const parent = await mkdtemp(path.join(tmpdir(), "dashbase-parent-"));
        const child = path.join(parent, "nested");
        await mkdir(child);
        await expect(migrateObjectStorage(parent, child)).rejects.toThrow("storage_path_nested");
    });

    it("reports a missing directory", async () => {
        await expect(validateStoragePath(path.join(tmpdir(), "dashbase-missing-dir"))).rejects.toThrow(
            "storage_path_missing",
        );
    });

    it("reports a file that is not a directory", async () => {
        const dir = await mkdtemp(path.join(tmpdir(), "dashbase-storage-"));
        const file = path.join(dir, "not-a-dir");
        await writeFile(file, "x");
        await expect(validateStoragePath(file)).rejects.toThrow("storage_path_not_directory");
    });

    it("builds the default under data/dashbase-objects", () => {
        expect(defaultStoragePath("/app")).toBe(path.resolve("/app", "data", "dashbase-objects"));
        expect(defaultStoragePath("/app/data")).toBe(path.resolve("/app/data", "dashbase-objects"));
    });
});
