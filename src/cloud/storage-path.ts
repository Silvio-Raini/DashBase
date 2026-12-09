import { ApiError, api } from "./api.js";
import { ct } from "./copy.js";

interface StoragePathState {
    path: string | null;
    configured: boolean;
    migrated?: boolean;
}

export interface StoragePathSaveResult {
    path: string;
    migrated: boolean;
}

/** Returns true when object storage is ready for uploads. */
export async function storagePathConfigured(): Promise<boolean> {
    const state = await api<StoragePathState>("/api/storage-path");
    return state.configured && Boolean(state.path);
}

export async function fetchStoragePath(): Promise<string | null> {
    const state = await api<StoragePathState>("/api/storage-path");
    return state.path;
}

export async function saveStoragePath(pathValue: string): Promise<StoragePathSaveResult> {
    const state = await api<StoragePathState>("/api/storage-path", {
        method: "PUT",
        body: JSON.stringify({ path: pathValue }),
    });
    if (!state.path) throw new ApiError(400, "invalid_storage_path");
    return { path: state.path, migrated: Boolean(state.migrated) };
}

/**
 * Blocks until a storage path is configured. Opens a required dialog when missing.
 * Returns false if the user cancels.
 */
export async function ensureStoragePathForUpload(): Promise<boolean> {
    if (await storagePathConfigured()) return true;
    return promptStoragePath();
}

function promptStoragePath(initial = ""): Promise<boolean> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "dashbase-storage-path-overlay";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.setAttribute("aria-labelledby", "dashbase-storage-path-title");

        const panel = document.createElement("div");
        panel.className = "dashbase-storage-path-panel";

        const title = document.createElement("h2");
        title.id = "dashbase-storage-path-title";
        title.textContent = ct("storagePathTitle");

        const hint = document.createElement("p");
        hint.textContent = ct("storagePathHint");

        const migrateNotice = document.createElement("p");
        migrateNotice.textContent = ct("storagePathMigrateNotice");

        const input = document.createElement("input");
        input.type = "text";
        input.autocomplete = "off";
        input.spellcheck = false;
        input.placeholder = storagePathPlaceholder();
        input.value = initial;

        const status = document.createElement("p");
        status.className = "dashbase-storage-path-status";
        status.hidden = true;

        const error = document.createElement("p");
        error.className = "dashbase-storage-path-error";
        error.hidden = true;

        const actions = document.createElement("div");
        actions.className = "dashbase-storage-path-actions";

        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "dc-btn dc-btn--secondary";
        cancel.textContent = ct("storagePathCancel");

        const save = document.createElement("button");
        save.type = "button";
        save.className = "dc-btn dc-btn--primary";
        save.textContent = ct("storagePathSave");

        const close = (ok: boolean) => {
            overlay.remove();
            resolve(ok);
        };

        cancel.addEventListener("click", () => close(false));
        save.addEventListener("click", () => {
            void (async () => {
                error.hidden = true;
                status.hidden = false;
                status.textContent = ct("storagePathMigrating");
                save.disabled = true;
                cancel.disabled = true;
                try {
                    const result = await saveStoragePath(input.value);
                    if (result.migrated) status.textContent = ct("storagePathMigrated");
                    else status.hidden = true;
                    close(true);
                } catch (err) {
                    status.hidden = true;
                    error.textContent = storagePathMessage(err);
                    error.hidden = false;
                    save.disabled = false;
                    cancel.disabled = false;
                }
            })();
        });
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter") save.click();
            if (event.key === "Escape") close(false);
        });

        actions.append(cancel, save);
        panel.append(title, hint, migrateNotice, createStoragePathHelp(true), input, status, error, actions);
        overlay.append(panel);
        document.body.append(overlay);
        input.focus();
    });
}

/** Compact help for Settings and the upload path dialog. */
export function createStoragePathHelp(openByDefault = false): HTMLDetailsElement {
    const details = document.createElement("details");
    details.className = "dashbase-storage-path-help";
    details.open = openByDefault;

    const summary = document.createElement("summary");
    summary.textContent = ct("storagePathHelpSummary");

    const body = document.createElement("div");
    body.className = "dashbase-storage-path-help-body";
    for (const key of [
        "storagePathHelpIntro",
        "storagePathHelpLocal",
        "storagePathHelpNasWindows",
        "storagePathHelpNasLinux",
        "storagePathHelpUnas",
        "storagePathHelpResult",
        "storagePathHelpWhere",
    ] as const) {
        const p = document.createElement("p");
        p.textContent = ct(key);
        body.append(p);
    }

    details.append(summary, body);
    return details;
}

export function storagePathPlaceholder(): string {
    const agent = navigator.userAgent.toLowerCase();
    if (agent.includes("win")) return "D:\\DashBaseVideos";
    return "/mnt/nas/dashbase";
}

export function storagePathMessage(err: unknown): string {
    const code = err instanceof ApiError ? err.code : "";
    if (code === "storage_path_required") return ct("storagePathRequired");
    if (code === "storage_path_missing") return ct("storagePathMissing");
    if (code === "storage_path_not_directory") return ct("storagePathNotDirectory");
    if (code === "storage_path_not_writable") return ct("storagePathNotWritable");
    if (code === "invalid_storage_path") return ct("storagePathInvalid");
    if (code === "storage_path_nested") return ct("storagePathNested");
    if (code === "storage_path_migrate_failed") return ct("storagePathMigrateFailed");
    return ct("error");
}
