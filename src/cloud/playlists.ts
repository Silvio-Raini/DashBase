import { api } from "./api.js";
import { cloudLang, ct } from "./copy.js";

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

/** Small name dialog for a new playlist. Returns null when cancelled. */
export function askPlaylistName(): Promise<string | null> {
    return new Promise((resolve) => {
        document.querySelector(".playlist-name-overlay")?.remove();
        const overlay = document.createElement("div");
        overlay.className = "playlist-name-overlay dashbase-storage-path-overlay";
        const panel = document.createElement("div");
        panel.className = "dashbase-storage-path-panel";
        const heading = document.createElement("h2");
        heading.textContent = ct("newCollection");
        const field = document.createElement("input");
        field.type = "text";
        field.maxLength = 80;
        field.autocomplete = "off";
        field.placeholder = ct("playlistName");
        field.setAttribute("aria-label", ct("playlistName"));
        const actions = document.createElement("div");
        actions.className = "dashbase-storage-path-actions";
        const finish = (value: string | null): void => {
            overlay.remove();
            resolve(value);
        };
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "dc-btn dc-btn--secondary";
        cancel.textContent = ct("close");
        cancel.addEventListener("click", () => finish(null));
        const save = document.createElement("button");
        save.type = "button";
        save.className = "dc-btn dc-btn--secondary";
        save.textContent = ct("save");
        save.addEventListener("click", () => finish(field.value.trim() || null));
        actions.append(cancel, save);
        panel.append(heading, field, actions);
        overlay.append(panel);
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(null);
        });
        field.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                finish(null);
            }
            if (event.key === "Enter") {
                event.preventDefault();
                finish(field.value.trim() || null);
            }
        });
        document.body.append(overlay);
        field.focus();
    });
}

export async function createPlaylistFromPrompt(): Promise<Playlist | null> {
    const name = await askPlaylistName();
    if (!name) return null;
    return createPlaylist(name);
}
