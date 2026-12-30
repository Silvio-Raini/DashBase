import { t } from "../i18n/index.js";
import { saveCloudPosterAsset } from "../ui/cloud-poster.js";
import { setDrawerOpen, syncDrawerA11y } from "../ui/mobile-drawer.js";
import { notify } from "../ui/notifications.js";
import { api } from "./api.js";
import { formatDuration } from "./asset-display.js";
import { confirmCloudDelete, confirmRemoveFromPlaylist, recordingSubject } from "./confirm-delete.js";
import { channelLabel, ct, formatBytes } from "./copy.js";
import { appUrl, navigate } from "./navigation.js";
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
    description.rows = 3;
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
        const url = appUrl(`/v/${encodeURIComponent(assetId)}`);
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
            const saveMembership = (on: boolean): void => {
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
            };
            box.addEventListener("change", () => {
                if (token !== paintToken || currentId !== assetId) return;
                if (box.checked) {
                    saveMembership(true);
                    return;
                }
                // The box stays ticked until the removal is confirmed.
                box.checked = true;
                void confirmRemoveFromPlaylist(asset, item.name, box).then((isConfirmed) => {
                    if (!isConfirmed || token !== paintToken || currentId !== assetId) return;
                    box.checked = false;
                    saveMembership(false);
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
        navigate("/library");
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
            const subject = recordingSubject(asset);
            void confirmCloudDelete({
                title: ct("clearTrimTitle"),
                subject: subject.subject,
                detail: `${formatDuration(trimStart)}–${formatDuration(trimEnd)}`,
                body: ct("clearTrimBody"),
                confirmLabel: ct("clearTrim"),
                opener: clear,
            }).then((isConfirmed) => {
                if (isConfirmed && currentId === assetId) clearTrim();
            });
        });
        const clearTrim = (): void => {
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
        };
        secondary.append(clear);
    }
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "dc-btn dc-btn--secondary";
    preview.id = "dashbase-library-preview";
    preview.textContent = t("player.preview.use");
    preview.addEventListener("click", () => {
        if (token !== paintToken || currentId !== assetId) return;
        preview.disabled = true;
        void saveCloudPosterAsset(assetId).then(
            () => {
                if (currentId !== assetId) return;
                preview.disabled = false;
                notify({ severity: "info", messageKey: "player.preview.saved" });
            },
            () => {
                if (currentId !== assetId) return;
                preview.disabled = false;
                notify({ severity: "error", messageKey: "player.preview.failed" });
            },
        );
    });
    secondary.append(back);
    actions.append(save, secondary);

    // The preview action stays with the form. Pinning it would hide the second
    // playlist row on a 900px desktop.
    scroll.append(details, sharing, playlistsSection, preview);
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
    const clearScroll = (): void => {
        if (scroll.style.maxHeight) scroll.style.maxHeight = "";
    };
    const overflowY = getComputedStyle(scroll).overflowY;
    if (overflowY !== "auto" && overflowY !== "scroll") {
        clearList();
        clearScroll();
        return;
    }
    const rows = [...list.querySelectorAll<HTMLElement>(":scope > .dashbase-library-detail-playlist")];
    clearList();
    clearScroll();
    if (rows.length === 0) return;

    const portOf = (): DOMRect => scroll.getBoundingClientRect();
    const isPartial = (el: HTMLElement, port: DOMRect): boolean => {
        const box = el.getBoundingClientRect();
        const visible = Math.min(box.bottom, port.bottom) - Math.max(box.top, port.top);
        return visible > 0.5 && visible + 0.5 < box.height;
    };
    const isFullyVisible = (el: HTMLElement, port: DOMRect): boolean => {
        const box = el.getBoundingClientRect();
        return box.top >= port.top - 0.5 && box.bottom <= port.bottom + 0.5;
    };

    const rowPartial = (row: HTMLElement, port: DOMRect): boolean => {
        const box = row.getBoundingClientRect();
        const listBox = list.getBoundingClientRect();
        const visible = Math.min(box.bottom, port.bottom, listBox.bottom) - Math.max(box.top, port.top, listBox.top);
        return visible > 0.5 && visible + 0.5 < box.height;
    };

    const port = portOf();
    if (rows.every((row) => !rowPartial(row, port)) && !isPartial(extra, port)) return;

    const available = port.bottom - Math.max(list.getBoundingClientRect().top, port.top);
    let count = 0;
    for (let n = 1; n <= rows.length; n += 1) {
        if (playlistRowsHeight(rows, n) <= available + 0.5) count = n;
        else break;
    }
    const capList = (rowsShown: number): void => {
        list.style.maxHeight = `${playlistRowsHeight(rows, rowsShown)}px`;
        list.style.overflowY = rowsShown < rows.length ? "auto" : "";
    };
    if (count >= 1 && count < rows.length) capList(count);

    // Prefer a fully visible new-playlist button over one more whole row.
    while (count > 1 && isPartial(extra, portOf())) {
        count -= 1;
        capList(count);
    }
    if (count >= 1 && isFullyVisible(extra, portOf()) && rows.every((row) => !rowPartial(row, portOf()))) return;

    // Keep playlist rows in the scroll content. End the port above a leftover sliver
    // so the pinned actions never cover half a row or half the button.
    const after = portOf();
    const sliver = rows.find((row) => rowPartial(row, after)) ?? (isPartial(extra, after) ? extra : null);
    if (!sliver) return;
    const edge = Math.max(0, sliver.getBoundingClientRect().top - after.top);
    if (edge > 0.5) scroll.style.maxHeight = `${edge}px`;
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
