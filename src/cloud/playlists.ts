import { activateModal, deactivateModal } from "../ui/modal-helper.js";
import { api } from "./api.js";
import { cloudLang, ct, ctName } from "./copy.js";
import { NAVIGATE_EVENT } from "./navigation.js";

export type PlaylistVisibility = "private" | "unlisted" | "public";

export interface Playlist {
    id: string;
    name: string;
    visibility: PlaylistVisibility;
    createdAt: string;
}

export async function listPlaylists(): Promise<Playlist[]> {
    const data = await api<{ collections: Playlist[] }>("/api/collections");
    return data.collections;
}

export async function createPlaylist(name: string): Promise<Playlist> {
    const created = await api<{ collection: Playlist }>("/api/collections", {
        method: "POST",
        body: JSON.stringify({ name }),
    });
    return created.collection;
}

export async function updatePlaylist(
    playlistId: string,
    change: Partial<Pick<Playlist, "name" | "visibility">>,
): Promise<void> {
    await api(`/api/collections/${playlistId}`, { method: "PATCH", body: JSON.stringify(change) });
}

export async function deletePlaylist(playlistId: string): Promise<void> {
    await api(`/api/collections/${playlistId}`, { method: "DELETE" });
}

export async function addAssetToPlaylist(playlistId: string, assetId: string): Promise<void> {
    await api(`/api/collections/${playlistId}/assets`, {
        method: "POST",
        body: JSON.stringify({ assetId }),
    });
}

export async function removeAssetFromPlaylist(playlistId: string, assetId: string): Promise<void> {
    await api(`/api/collections/${playlistId}/assets/${assetId}`, { method: "DELETE" });
}

export function sortPlaylists(items: Playlist[]): Playlist[] {
    const locale = cloudLang() === "de" ? "de" : "en";
    return [...items].sort((a, b) => a.name.localeCompare(b.name, locale));
}

let closeOpenDialog: (() => void) | null = null;

/** Small name dialog for a new or existing playlist. Returns null when cancelled. */
export function askPlaylistName(
    { title, value }: { title: string; value: string } = { title: ct("newCollection"), value: "" },
): Promise<string | null> {
    return new Promise((resolve) => {
        closeOpenDialog?.();
        const overlay = document.createElement("div");
        overlay.className = "dashbase-storage-path-overlay";
        const panel = document.createElement("form");
        panel.className = "dashbase-storage-path-panel";
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
        panel.setAttribute("aria-labelledby", "dashbase-playlist-name-title");
        const heading = document.createElement("h2");
        heading.id = "dashbase-playlist-name-title";
        heading.textContent = title;
        const field = document.createElement("input");
        field.type = "text";
        field.required = true;
        field.maxLength = 80;
        field.autocomplete = "off";
        field.value = value;
        field.placeholder = ct("playlistName");
        field.setAttribute("aria-label", ct("playlistName"));
        const actions = document.createElement("div");
        actions.className = "dashbase-storage-path-actions";
        const finish = (name: string | null): void => {
            closeOpenDialog = null;
            stopRouteCancel(cancelNaming);
            deactivateModal(overlay);
            overlay.remove();
            resolve(name);
        };
        const cancelNaming = (): void => finish(null);
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "dc-btn dc-btn--secondary";
        cancel.textContent = ct("close");
        cancel.addEventListener("click", cancelNaming);
        const save = document.createElement("button");
        save.type = "submit";
        save.className = "dc-btn dc-btn--primary";
        save.textContent = ct("save");
        actions.append(cancel, save);
        panel.append(heading, field, actions);
        panel.addEventListener("submit", (event) => {
            event.preventDefault();
            finish(field.value.trim() || null);
        });
        overlay.append(panel);
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) cancelNaming();
        });
        // The dialog lives outside the page, which Back would replace beneath it.
        listenRouteCancel(cancelNaming);
        closeOpenDialog = cancelNaming;
        document.body.append(overlay);
        activateModal(overlay, { onClose: cancelNaming, initialFocus: field });
        field.select();
    });
}

/** Confirms deleting a playlist. Returns false when cancelled. */
export function askDeletePlaylist(name: string): Promise<boolean> {
    return new Promise((resolve) => {
        closeOpenDialog?.();
        const overlay = document.createElement("div");
        overlay.className = "dashbase-storage-path-overlay";
        const panel = document.createElement("div");
        panel.className = "dashbase-storage-path-panel";
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
        panel.setAttribute("aria-labelledby", "dashbase-playlist-delete-title");
        const heading = document.createElement("h2");
        heading.id = "dashbase-playlist-delete-title";
        heading.textContent = ctName("deletePlaylistTitle", name);
        const hint = document.createElement("p");
        hint.textContent = ct("deletePlaylistHint");
        const actions = document.createElement("div");
        actions.className = "dashbase-storage-path-actions";
        const finish = (confirmed: boolean): void => {
            closeOpenDialog = null;
            stopRouteCancel(cancelDelete);
            deactivateModal(overlay);
            overlay.remove();
            resolve(confirmed);
        };
        const cancelDelete = (): void => finish(false);
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "dc-btn dc-btn--secondary";
        cancel.textContent = ct("close");
        cancel.addEventListener("click", cancelDelete);
        const confirm = document.createElement("button");
        confirm.type = "button";
        confirm.className = "dc-btn dc-btn--primary";
        confirm.textContent = ct("deletePlaylist");
        confirm.addEventListener("click", () => finish(true));
        actions.append(cancel, confirm);
        panel.append(heading, hint, actions);
        overlay.append(panel);
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) cancelDelete();
        });
        listenRouteCancel(cancelDelete);
        closeOpenDialog = cancelDelete;
        document.body.append(overlay);
        activateModal(overlay, { onClose: cancelDelete, initialFocus: cancel });
    });
}

function listenRouteCancel(cancel: () => void): void {
    window.addEventListener("popstate", cancel);
    window.addEventListener(NAVIGATE_EVENT, cancel);
    window.addEventListener("hashchange", cancel);
}

function stopRouteCancel(cancel: () => void): void {
    window.removeEventListener("popstate", cancel);
    window.removeEventListener(NAVIGATE_EVENT, cancel);
    window.removeEventListener("hashchange", cancel);
}

export async function createPlaylistFromPrompt(): Promise<Playlist | null> {
    const name = await askPlaylistName();
    if (!name) return null;
    return createPlaylist(name);
}
