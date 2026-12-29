import { setDrawerOpen, syncDrawerA11y } from "../ui/mobile-drawer.js";
import { api } from "./api.js";
import { channelLabel, ct, formatBytes } from "./copy.js";
import {
    addAssetToPlaylist,
    createPlaylistFromPrompt,
    listPlaylists,
    removeAssetFromPlaylist,
    sortPlaylists,
    type Playlist,
} from "./playlists.js";

type Visibility = "private" | "unlisted" | "public";

/** A share URL is useful only when strangers can open the video. */
function canCopyVideoLink(visibility: Visibility): boolean {
    return visibility === "public" || visibility === "unlisted";
}

interface DetailAsset {
    id: string;
    filename: string;
    byteSize: number;
    description?: string | null;
    channel?: string | null;
    tags?: string[];
    collectionIds?: string[];
    visibility?: Visibility;
    durationSec?: number | null;
    overlay?: { trimStartSec?: number; trimEndSec?: number | null } | null;
}

let currentId: string | null = null;
let paintToken = 0;
let releasePlaylistFit: (() => void) | null = null;

export function hideLibraryDetailRail(): void {
    paintToken += 1;
    stopPlaylistFit();
    document.getElementById("dashbase-library-detail")?.remove();
    currentId = null;
    syncDrawerA11y();
}

/** Fills the editor sidebar with title, keywords and playlist membership. */
export async function showLibraryDetailRail(assetId: string): Promise<void> {
    const token = ++paintToken;
    stopPlaylistFit();
    currentId = assetId;
    document.body.classList.remove("sidebar-collapsed");
    // The stacked phone layout puts this panel under the player, not in the trip drawer.
    setDrawerOpen(false);
    syncDrawerA11y();
    const panel = ensurePanel();
    panel.replaceChildren();

    const heading = document.createElement("h2");
    heading.textContent = ct("editDetails");
    const status = document.createElement("p");
    status.className = "dashbase-library-detail-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.hidden = true;
    const head = document.createElement("div");
    head.className = "dashbase-library-detail-head";
    head.append(heading, status);
    panel.append(head);

    let asset: DetailAsset;
    let playlists: Playlist[] = [];
    try {
        const [loaded, listed] = await Promise.all([
            api<{ asset: DetailAsset }>(`/api/assets/${assetId}`),
            listPlaylists(),
        ]);
        asset = loaded.asset;
        playlists = sortPlaylists(listed);
    } catch {
        if (token !== paintToken) return;
        status.hidden = false;
        status.textContent = ct("error");
        return;
    }
    if (token !== paintToken || currentId !== assetId) return;

    const meta = document.createElement("p");
    meta.className = "dashbase-library-detail-meta";
    const bits = [asset.filename, formatBytes(asset.byteSize)];
    const angle = channelLabel(asset.channel);
    if (angle) bits.push(angle);
    meta.textContent = bits.join(" · ");
    head.append(meta, status);

    const title = document.createElement("input");
    title.id = "dashbase-library-title";
    title.type = "text";
    title.maxLength = 4000;
    title.placeholder = ct("title");
    title.autocomplete = "off";

    const description = document.createElement("textarea");
    description.id = "dashbase-library-description";
    description.rows = 4;
    description.maxLength = 4000;
    description.placeholder = ct("description");
    // One stored field: short title line, optional longer text after a blank line.
    const stored = asset.description?.trim() ?? "";
    const split = stored.indexOf("\n\n");
    if (split >= 0) {
        title.value = stored.slice(0, split).trim();
        description.value = stored.slice(split + 2).trim();
    } else {
        title.value = stored;
        description.value = "";
    }

    const keywords = document.createElement("input");
    keywords.id = "dashbase-library-keywords";
    keywords.type = "text";
    keywords.placeholder = ct("keywordsHint");
    keywords.autocomplete = "off";
    keywords.value = (asset.tags ?? []).join(", ");

    const details = document.createElement("div");
    details.className = "dashbase-library-detail-section";
    details.append(field(ct("title"), title), field(ct("description"), description), field(ct("keywords"), keywords));
    const scroll = document.createElement("div");
    scroll.className = "dashbase-library-detail-scroll";

    const visibilityField = document.createElement("div");
    visibilityField.className = "dashbase-library-detail-field";
    const visibilityLabel = document.createElement("label");
    visibilityLabel.className = "dashbase-library-detail-label";
    visibilityLabel.htmlFor = "dashbase-library-visibility";
    visibilityLabel.textContent = ct("visibility");
    const visibility = document.createElement("select");
    visibility.id = "dashbase-library-visibility";
    visibility.className = "settings-select";
    for (const option of [
        { value: "private", label: ct("visibilityPrivate") },
        { value: "unlisted", label: ct("visibilityUnlisted") },
        { value: "public", label: ct("visibilityPublic") },
    ] as const) {
        const node = document.createElement("option");
        node.value = option.value;
        node.textContent = option.label;
        visibility.append(node);
    }
    const initialVisibility = asset.visibility ?? "private";
    visibility.value = initialVisibility;
    let savedVisibility: Visibility = initialVisibility;
    const visibilityHint = document.createElement("p");
    visibilityHint.className = "dashbase-library-detail-meta";
    visibilityHint.textContent = ct("visibilityUnlistedHint");
    visibilityHint.hidden = visibility.value !== "unlisted";
    const linkRow = document.createElement("div");
    linkRow.className = "dashbase-library-detail-link-row";
    const copyLink = document.createElement("button");
    copyLink.type = "button";
    copyLink.className = "dc-btn dc-btn--secondary";
    copyLink.textContent = ct("copyPublicLink");
    copyLink.addEventListener("click", () => {
        if (!canCopyVideoLink(savedVisibility) || visibility.value === "private") return;
        const url = `${location.origin}${location.pathname}#/v/${encodeURIComponent(assetId)}`;
        void navigator.clipboard.writeText(url).then(
            () => {
                status.hidden = false;
                status.textContent = ct("publicLinkCopied");
            },
            () => {
                status.hidden = false;
                status.textContent = ct("error");
            },
        );
    });
    linkRow.append(copyLink);
    const syncVisibilityChrome = (): void => {
        visibilityHint.hidden = visibility.value !== "unlisted";
        // Hide as soon as the owner picks Private, and keep Copy link off until
        // Public or Link only is actually saved.
        const showCopy = canCopyVideoLink(savedVisibility) && visibility.value !== "private";
        linkRow.hidden = !showCopy;
        copyLink.hidden = !showCopy;
    };
    syncVisibilityChrome();
    visibility.addEventListener("change", () => {
        if (token !== paintToken || currentId !== assetId) return;
        const next = visibility.value as Visibility;
        syncVisibilityChrome();
        status.hidden = false;
        status.textContent = ct("saving");
        visibility.disabled = true;
        void api(`/api/assets/${assetId}`, {
            method: "PATCH",
            body: JSON.stringify({ visibility: next }),
        })
            .then(() => {
                if (currentId !== assetId) return;
                savedVisibility = next;
                status.textContent = ct("saved");
            })
            .catch(() => {
                if (currentId !== assetId) return;
                visibility.value = savedVisibility;
                status.textContent = ct("error");
            })
            .finally(() => {
                if (currentId !== assetId) return;
                visibility.disabled = false;
                syncVisibilityChrome();
            });
    });
    visibilityField.append(visibilityLabel, visibility, visibilityHint, linkRow);
    const sharing = document.createElement("div");
    sharing.className = "dashbase-library-detail-section";
    sharing.append(visibilityField);

    const playlistField = document.createElement("div");
    playlistField.className = "dashbase-library-detail-field";
    const playlistLabel = document.createElement("span");
    playlistLabel.className = "dashbase-library-detail-label";
    playlistLabel.textContent = ct("addToPlaylist");
    const playlistList = document.createElement("div");
    playlistList.className = "dashbase-library-detail-playlists";
    playlistList.setAttribute("role", "group");
    playlistList.setAttribute("aria-label", ct("addToPlaylist"));
    const membership = new Set(asset.collectionIds ?? []);

    const paintPlaylistOptions = (items: Playlist[]): void => {
        playlistList.replaceChildren();
        if (items.length === 0) {
            const empty = document.createElement("p");
            empty.className = "dashbase-library-detail-meta";
            empty.textContent = ct("noPlaylists");
            playlistList.append(empty);
            return;
        }
        for (const item of items) {
            const row = document.createElement("label");
            row.className = "dashbase-library-detail-playlist";
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = membership.has(item.id);
            box.addEventListener("change", () => {
                if (token !== paintToken || currentId !== assetId) return;
                const on = box.checked;
                status.hidden = false;
                status.textContent = ct("saving");
                const request = on ? addAssetToPlaylist(item.id, assetId) : removeAssetFromPlaylist(item.id, assetId);
                void request
                    .then(() => {
                        if (currentId !== assetId) return;
                        if (on) membership.add(item.id);
                        else membership.delete(item.id);
                        status.textContent = ct("saved");
                    })
                    .catch(() => {
                        if (currentId !== assetId) return;
                        box.checked = !on;
                        status.textContent = ct("error");
                    });
            });
            const name = document.createElement("span");
            name.textContent = item.name;
            row.append(box, name);
            playlistList.append(row);
        }
    };
    paintPlaylistOptions(playlists);

    const createPlaylistBtn = document.createElement("button");
    createPlaylistBtn.type = "button";
    createPlaylistBtn.className = "dc-btn dc-btn--secondary dashbase-library-detail-playlist-new";
    createPlaylistBtn.textContent = ct("newCollection");
    createPlaylistBtn.addEventListener("click", () => {
        void createPlaylistFromPrompt().then(async (created) => {
            if (!created || token !== paintToken || currentId !== assetId) return;
            status.hidden = false;
            status.textContent = ct("saving");
            try {
                await addAssetToPlaylist(created.id, assetId);
                membership.add(created.id);
                playlists = sortPlaylists([...playlists, created]);
                paintPlaylistOptions(playlists);
                status.textContent = ct("saved");
            } catch {
                status.textContent = ct("error");
            }
        });
    });
    playlistField.append(playlistLabel, playlistList, createPlaylistBtn);
    const playlistsSection = document.createElement("div");
    playlistsSection.className = "dashbase-library-detail-section";
    playlistsSection.append(playlistField);

    const actions = document.createElement("div");
    actions.className = "dashbase-library-detail-actions";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "dc-btn dc-btn--primary";
    save.textContent = ct("save");
    const back = document.createElement("button");
    back.type = "button";
    back.className = "dc-btn dc-btn--secondary";
    back.textContent = ct("backToLibrary");
    back.addEventListener("click", () => {
        location.hash = "/library";
    });
    const secondary = document.createElement("div");
    secondary.className = "dashbase-library-detail-actions-row";
    const trimStart = asset.overlay?.trimStartSec ?? 0;
    const trimEnd = asset.overlay?.trimEndSec;
    const duration = asset.durationSec;
    const coversFile = duration != null && trimStart <= 0.05 && trimEnd != null && trimEnd >= duration - 0.05;
    if (typeof trimEnd === "number" && trimEnd > trimStart + 0.2 && !coversFile) {
        const clear = document.createElement("button");
        clear.type = "button";
        clear.className = "dc-btn dc-btn--secondary";
        clear.textContent = ct("clearTrim");
        clear.addEventListener("click", () => {
            clear.disabled = true;
            void api(`/api/assets/${assetId}/trim`, { method: "POST", body: JSON.stringify({ clear: true }) })
                .then(() => {
                    if (currentId !== assetId) return;
                    status.hidden = false;
                    status.textContent = ct("trimCleared");
                    clear.hidden = true;
                })
                .catch(() => {
                    if (currentId !== assetId) return;
                    clear.disabled = false;
                    status.hidden = false;
                    status.textContent = ct("error");
                });
        });
        secondary.append(clear);
    }
    secondary.append(back);
    actions.append(save, secondary);

    scroll.append(details, sharing, playlistsSection);
    panel.append(scroll, actions);
    stopPlaylistFit();
    releasePlaylistFit = bindPlaylistRowFit(scroll, playlistList, createPlaylistBtn);

    save.addEventListener("click", () => {
        if (token !== paintToken || currentId !== assetId) return;
        const titleText = title.value.trim();
        const bodyText = description.value.trim();
        const combined = bodyText ? (titleText ? `${titleText}\n\n${bodyText}` : bodyText) : titleText;
        if (!combined) {
            status.hidden = false;
            status.textContent = ct("descriptionRequired");
            return;
        }
        const names = keywords.value
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean);
        status.hidden = false;
        status.textContent = ct("saving");
        void api(`/api/assets/${assetId}`, { method: "PATCH", body: JSON.stringify({ description: combined }) })
            .then(() => api(`/api/assets/${assetId}/tags`, { method: "PUT", body: JSON.stringify({ names }) }))
            .then(() => {
                if (currentId !== assetId) return;
                status.textContent = ct("saved");
            })
            .catch(() => {
                if (currentId !== assetId) return;
                status.textContent = ct("error");
            });
    });
}

function ensurePanel(): HTMLElement {
    const sidebar = document.getElementById("sidebar");
    if (!sidebar) {
        const orphan = document.createElement("div");
        orphan.id = "dashbase-library-detail";
        orphan.className = "dashbase-library-detail-rail";
        return orphan;
    }
    let panel = document.getElementById("dashbase-library-detail");
    if (!panel) {
        panel = document.createElement("div");
        panel.id = "dashbase-library-detail";
        panel.className = "dashbase-library-detail-rail";
        sidebar.append(panel);
    }
    return panel;
}

function stopPlaylistFit(): void {
    releasePlaylistFit?.();
    releasePlaylistFit = null;
}

/** Keeps playlist rows whole: either fully in the panel scrollport, or scrolled inside the list. */
function bindPlaylistRowFit(scroll: HTMLElement, list: HTMLElement, extra: HTMLElement): () => void {
    const fit = (): void => fitPlaylistRows(scroll, list, extra);
    const observer = new ResizeObserver(fit);
    observer.observe(scroll);
    observer.observe(list);
    const mutations = new MutationObserver(fit);
    mutations.observe(list, { childList: true });
    scroll.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    requestAnimationFrame(fit);
    return () => {
        observer.disconnect();
        mutations.disconnect();
        scroll.removeEventListener("scroll", fit);
        window.removeEventListener("resize", fit);
    };
}

function fitPlaylistRows(scroll: HTMLElement, list: HTMLElement, extra: HTMLElement): void {
    const clearList = (): void => {
        if (list.style.maxHeight) list.style.maxHeight = "";
        if (list.style.overflowY) list.style.overflowY = "";
    };
    const overflowY = getComputedStyle(scroll).overflowY;
    if (overflowY !== "auto" && overflowY !== "scroll") {
        clearList();
        if (scroll.style.maxHeight) scroll.style.maxHeight = "";
        return;
    }
    const rows = [...list.querySelectorAll<HTMLElement>(":scope > .dashbase-library-detail-playlist")];
    clearList();
    const fitRows = (): void => {
        if (rows.length === 0) return;
        const port = scroll.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        const start = Math.max(listRect.top, port.top);
        const available = port.bottom - start;
        let count = 0;
        for (let n = 1; n <= rows.length; n += 1) {
            if (playlistRowsHeight(rows, n) <= available + 0.5) count = n;
            else break;
        }
        const total = playlistRowsHeight(rows, rows.length);
        if (count === rows.length && total <= available + 0.5) return;
        const height = count > 0 ? playlistRowsHeight(rows, count) : 0;
        list.style.maxHeight = `${height}px`;
        list.style.overflowY = count > 0 && count < rows.length ? "auto" : "hidden";
    };
    fitRows();
    const clipPartialButton = (): boolean => {
        const port = scroll.getBoundingClientRect();
        const button = extra.getBoundingClientRect();
        const visible = Math.min(button.bottom, port.bottom) - Math.max(button.top, port.top);
        if (!(visible > 0.5 && visible + 0.5 < button.height)) return false;
        // End the scrollport on the last whole playlist row so the next control is not a sliver.
        scroll.style.maxHeight = `${Math.max(0, list.getBoundingClientRect().bottom - port.top)}px`;
        return true;
    };
    if (clipPartialButton()) {
        fitRows();
        return;
    }
    if (!scroll.style.maxHeight) return;
    const button = extra.getBoundingClientRect();
    const port = scroll.getBoundingClientRect();
    const fullyVisible = button.top >= port.top - 0.5 && button.bottom <= port.bottom + 0.5;
    if (!fullyVisible) return;
    scroll.style.maxHeight = "";
    fitRows();
    clipPartialButton();
}

function playlistRowsHeight(rows: HTMLElement[], count: number): number {
    const first = rows[0]!;
    const last = rows[count - 1]!;
    return last.offsetTop + last.offsetHeight - first.offsetTop;
}

function field(labelText: string, control: HTMLElement): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "dashbase-library-detail-field";
    const label = document.createElement("label");
    label.className = "dashbase-library-detail-label";
    label.htmlFor = control.id;
    label.textContent = labelText;
    wrap.append(label, control);
    return wrap;
}
