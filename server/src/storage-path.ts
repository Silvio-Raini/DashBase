import { randomUUID } from "node:crypto";
import { access, constants, cp, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const OBJECT_STORAGE_PATH_KEY = "object_storage_path";

export type StoragePathError =
    | "storage_path_required"
    | "invalid_storage_path"
    | "storage_path_missing"
    | "storage_path_not_directory"
    | "storage_path_not_writable"
    | "storage_path_nested"
    | "storage_path_migrate_failed";

export interface StoragePathChange {
    path: string;
    migrated: boolean;
}

export interface StoragePathConfig {
    get(): Promise<string | null>;
    /** Ensures a usable path exists (DB value or local default). */
    ensureSeeded(): Promise<string | null>;
    /**
     * Validates the new folder, moves all stored objects there when the path
     * changes, then persists. Throws Error with StoragePathError message.
     */
    set(raw: string): Promise<StoragePathChange>;
    ensureReady(): Promise<StoragePathError | null>;
}

export interface StoragePathOptions {
    load: () => Promise<string | null>;
    save: (absolutePath: string) => Promise<void>;
    validate?: (absolutePath: string) => Promise<void>;
    /** When no path is stored yet, create and use a local default folder. Default true. */
    seedDefault?: boolean;
    defaultPath?: () => string;
}

/**
 * Local fallback so a fresh install can upload without opening Settings first.
 * When `cwd` is already a dedicated data root (DASHBASE_DATA_DIR), objects live
 * at `<cwd>/dashbase-objects`; otherwise at `<cwd>/data/dashbase-objects`.
 */
export function defaultStoragePath(cwd: string = process.cwd()): string {
    const base = path.resolve(cwd);
    if (path.basename(base) === "data") return path.join(base, "dashbase-objects");
    return path.join(base, "data", "dashbase-objects");
}

export async function prepareDefaultStoragePath(cwd: string = process.cwd()): Promise<string> {
    const dir = defaultStoragePath(cwd);
    await mkdir(dir, { recursive: true });
    return dir;
}

/** Instance-level object-storage host path. Override anytime in the web panel. */
export function createStoragePathConfig(options: StoragePathOptions): StoragePathConfig {
    const validate = options.validate ?? validateStoragePath;
    const seedDefault = options.seedDefault !== false;
    const resolveDefault = options.defaultPath ?? defaultStoragePath;
    let cache: string | null | undefined;

    async function read(): Promise<string | null> {
        if (cache !== undefined) return cache;
        cache = normalizeConfigured(await options.load());
        return cache;
    }

    async function ensureSeeded(): Promise<string | null> {
        const existing = await read();
        if (existing) return existing;
        if (!seedDefault) return null;
        const dir = resolveDefault();
        await mkdir(dir, { recursive: true });
        await validate(dir);
        await options.save(dir);
        cache = dir;
        return dir;
    }

    return {
        async get() {
            return ensureSeeded();
        },
        ensureSeeded,
        async set(raw: string) {
            const absolute = normalizeInput(raw);
            if (!absolute) throw pathError("invalid_storage_path");
            try {
                await validate(absolute);
            } catch (err) {
                if (err instanceof Error && isStoragePathError(err.message)) throw err;
                throw pathError("storage_path_not_writable");
            }
            const previous = await read();
            let migrated = false;
            if (previous && previous !== absolute) {
                assertNotNestedRoots(previous, absolute);
                try {
                    await migrateObjectStorage(previous, absolute);
                } catch (err) {
                    if (err instanceof Error && isStoragePathError(err.message)) throw err;
                    throw pathError("storage_path_migrate_failed");
                }
                migrated = true;
            }
            await options.save(absolute);
            cache = absolute;
            return { path: absolute, migrated };
        },
        async ensureReady() {
            const current = await ensureSeeded();
            if (!current) return "storage_path_required";
            try {
                await validate(current);
                return null;
            } catch (err) {
                if (err instanceof Error && isStoragePathError(err.message)) {
                    return err.message as StoragePathError;
                }
                return "storage_path_not_writable";
            }
        },
    };
}

/** Moves objects/ and .multipart/ from one configured root to another. */
export async function migrateObjectStorage(fromRoot: string, toRoot: string): Promise<void> {
    const from = path.resolve(fromRoot);
    const to = path.resolve(toRoot);
    if (from === to) return;
    assertNotNestedRoots(from, to);
    for (const name of ["objects", ".multipart"] as const) {
        await transferDirectory(path.join(from, name), path.join(to, name));
    }
}

export function assertNotNestedRoots(fromRoot: string, toRoot: string): void {
    const from = path.resolve(fromRoot);
    const to = path.resolve(toRoot);
    if (from === to) return;
    const fromPrefix = from.endsWith(path.sep) ? from : from + path.sep;
    const toPrefix = to.endsWith(path.sep) ? to : to + path.sep;
    if (toPrefix.startsWith(fromPrefix) || fromPrefix.startsWith(toPrefix)) {
        throw pathError("storage_path_nested");
    }
}

async function transferDirectory(from: string, to: string): Promise<void> {
    let sourceExists = true;
    try {
        const info = await stat(from);
        if (!info.isDirectory()) throw pathError("storage_path_migrate_failed");
    } catch (err) {
        if (err instanceof Error && isStoragePathError(err.message)) throw err;
        sourceExists = false;
    }
    if (!sourceExists) return;

    await mkdir(path.dirname(to), { recursive: true });
    let destinationExists = true;
    try {
        await access(to);
    } catch {
        destinationExists = false;
    }

    if (!destinationExists) {
        try {
            await rename(from, to);
            return;
        } catch {
            // Cross-device rename fails; fall through to copy.
        }
    }

    await cp(from, to, { recursive: true, force: true });
    await rm(from, { recursive: true, force: true });
}

export async function validateStoragePath(absolutePath: string): Promise<void> {
    let info: Awaited<ReturnType<typeof stat>>;
    try {
        info = await stat(absolutePath);
    } catch {
        throw pathError("storage_path_missing");
    }
    if (!info.isDirectory()) throw pathError("storage_path_not_directory");
    try {
        await access(absolutePath, constants.R_OK | constants.W_OK);
    } catch {
        throw pathError("storage_path_not_writable");
    }
    // Uploads start at the same time; a shared probe would vanish under another check.
    const probe = path.join(absolutePath, `.dashbase-write-probe-${randomUUID()}`);
    try {
        await writeFile(probe, "ok", "utf8");
        await access(probe, constants.R_OK);
    } catch {
        throw pathError("storage_path_not_writable");
    } finally {
        try {
            const { unlink } = await import("node:fs/promises");
            await unlink(probe);
        } catch {
            // ignore cleanup failure
        }
    }
}

function normalizeInput(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return path.resolve(trimmed);
}

function normalizeConfigured(value: string | null | undefined): string | null {
    if (value == null) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return path.resolve(trimmed);
}

function pathError(code: StoragePathError): Error {
    return new Error(code);
}

function isStoragePathError(message: string): message is StoragePathError {
    return (
        message === "storage_path_required" ||
        message === "invalid_storage_path" ||
        message === "storage_path_missing" ||
        message === "storage_path_not_directory" ||
        message === "storage_path_not_writable" ||
        message === "storage_path_nested" ||
        message === "storage_path_migrate_failed"
    );
}
