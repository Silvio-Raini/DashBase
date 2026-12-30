import { type Asset, formatDuration, formatRecordedAt, libraryTitle, recordingDate } from "./asset-display.js";
import { visibleDurationSec } from "./visible-cut.js";
import { api } from "./api.js";
import { confirmRemoveFromPlaylist } from "./confirm-delete.js";
import { channelLabel, countLabel, ct, formatBytes } from "./copy.js";
import { button, buttonLink, el, ICONS, iconAction, lucide, text } from "./elements.js";
import { pageEmpty } from "./page-empty.js";
import {
    askDeletePlaylist,
    askPlaylistName,
    createPlaylist,
    deletePlaylist,
    listPlaylists,
    type Playlist,
    type PlaylistVisibility,
    removeAssetFromPlaylist,
    sortPlaylists,
    updatePlaylist,
} from "./playlists.js";
import { appHref, appUrl, navigate } from "./navigation.js";
import { readRoute } from "./routes.js";
import "./playlists-page.css";

interface PageHost {
    renderCard: (asset: Asset, onRemove: (opener: HTMLElement) => void) => HTMLElement;
    /** Loads and shows the current page again. */
    refresh: () => void;
}

type VideoView = "list" | "grid";

const VIEW_KEY = "dashbase-playlist-view";
const LAST_KEY = "dashbase-playlist-last";
/** Below this width the playlists and the open playlist are two screens. */
const NARROW = "(max-width: 800px)";

/** Playlists on the left, the open playlist with its details and videos beside them. */
export async function playlistsPage(selectedId: string | null, host: PageHost): Promise<HTMLElement> {
    const playlists = sortPlaylists(await listPlaylists());
    const page = el("section", "page playlists-page");
    const problem = statusLine();
    const create = (): void => {
        void createFromPrompt(problem);
    };
    if (playlists.length === 0) {
        page.classList.add("is-empty");
        page.append(
            text("h1", ct("collections")),
            pageEmpty({
                title: ct("noPlaylistsTitle"),
                hint: ct("noPlaylistsHint"),
                action: button(ct("newCollection"), create, "primary"),
            }),
            problem,
        );
        return page;
    }

    const openId = selectedId ?? openDefault(playlists);
    const active = playlists.find((item) => item.id === openId) ?? null;
    const assets = active ? await loadVideos(active.id) : [];
    if (active) writeSetting(LAST_KEY, active.id);

    page.dataset.screen = openId ? "detail" : "index";
    page.dataset.playlist = openId ?? "";
    const nav = playlistNav(playlists, active, create);
    nav.append(problem);
    const main = el("div", "playlist-main");
    main.append(backLink());
    if (active) main.append(playlistDetail(active, assets, nav, host));
    else {
        main.append(
            openId
                ? pageEmpty({ title: ct("playlistMissingTitle"), hint: ct("playlistMissingHint") })
                : pageEmpty({ title: ct("selectPlaylistTitle"), hint: ct("selectPlaylist") }),
        );
    }
    page.append(nav, main);
    keepPlace(page);
    return page;
}

/**
 * Wide layouts always show a playlist, so a bare address gets the last one.
 * Narrow layouts show the playlists themselves.
 */
function openDefault(playlists: Playlist[]): string | null {
    if (window.matchMedia(NARROW).matches) return null;
    const last = readSetting(LAST_KEY);
    const id = (playlists.find((item) => item.id === last) ?? playlists[0])?.id ?? null;
    const now = readRoute();
    // The visitor may have moved on while the playlists were loading.
    if (id && now.path === "/playlists" && !now.params.get("id")) {
        history.replaceState(null, "", appHref(playlistRoute(id)));
    }
    return id;
}

async function loadVideos(playlistId: string): Promise<Asset[]> {
    const data = await api<{ assets: Asset[] }>(
        `/api/assets?surface=library&sort=recorded&order=desc&collectionId=${encodeURIComponent(playlistId)}`,
    );
    return data.assets;
}

/** A row can stand for several cameras of one recording; all of them leave the playlist. */
async function removeRecording(playlistId: string, assetId: string): Promise<void> {
    const [listed, cameras] = await Promise.all([
        api<{ assets: Asset[] }>(`/api/assets?collectionId=${encodeURIComponent(playlistId)}`),
        api<{ assets: { id: string }[] }>(`/api/assets/${assetId}/channels`),
    ]);
    const ids = new Set(cameras.assets.map((asset) => asset.id));
    for (const { id } of listed.assets) {
        if (id === assetId || ids.has(id)) await removeAssetFromPlaylist(playlistId, id);
    }
}

async function createFromPrompt(problem: HTMLElement): Promise<void> {
    const name = await askPlaylistName();
    if (!name) return;
    try {
        const created = await createPlaylist(name);
        navigate(playlistRoute(created.id));
    } catch {
        problem.textContent = ct("error");
    }
}

function playlistRoute(id: string): string {
    return `/playlists?id=${encodeURIComponent(id)}`;
}

function playlistNav(playlists: Playlist[], active: Playlist | null, create: () => void): HTMLElement {
    const nav = el("nav", "playlist-nav");
    nav.setAttribute("aria-label", ct("collections"));
    const add = button(ct("newCollection"), create);
    add.prepend(lucide(ICONS.plus));
    add.dataset.focusKey = "create";
    const list = el("ul", "playlist-nav-list");
    for (const item of playlists) {
        const link = el("a", "playlist-nav-link");
        link.href = appHref(playlistRoute(item.id));
        link.title = item.name;
        link.dataset.focusKey = `playlist:${item.id}`;
        if (item.id === active?.id) link.setAttribute("aria-current", "page");
        link.append(el("span", "playlist-nav-name", item.name), visibilityMark(item.visibility));
        const row = el("li", "");
        row.append(link);
        list.append(row);
    }
    nav.append(text("h1", ct("collections")), add, list);
    return nav;
}

/** Shared playlists carry a mark; private ones, the default, stay plain. */
function visibilityMark(visibility: PlaylistVisibility): HTMLElement {
    const mark = el("span", "playlist-nav-mark");
    if (visibility === "private") return mark;
    const name = visibility === "public" ? ct("visibilityPublic") : ct("visibilityUnlisted");
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", name);
    mark.title = name;
    mark.append(lucide(visibility === "public" ? ICONS.globe : ICONS.link));
    return mark;
}

function backLink(): HTMLElement {
    const link = el("a", "playlist-back", ct("allPlaylists"));
    link.href = appHref("/playlists");
    link.prepend(lucide(ICONS.chevronLeft));
    return link;
}

function playlistDetail(playlist: Playlist, assets: Asset[], nav: HTMLElement, host: PageHost): HTMLElement {
    const detail = el("article", "playlist-detail");
    const status = statusLine();
    detail.append(playlistHead(playlist, assets, nav, status, host));
    if (assets.length === 0) {
        detail.append(
            pageEmpty({
                title: ct("emptyPlaylist"),
                hint: ct("emptyPlaylistHint"),
                action: buttonLink(appHref("/library"), ct("library"), "primary"),
            }),
        );
        return detail;
    }

    const remove = (asset: Asset, opener: HTMLElement): void => {
        void confirmRemoveFromPlaylist(asset, playlist.name, opener).then((isConfirmed) => {
            if (!isConfirmed) return;
            status.textContent = ct("saving");
            void removeRecording(playlist.id, asset.id).then(host.refresh, () => {
                status.textContent = ct("error");
            });
        });
    };
    const videos = el("div", "");
    const show = (view: VideoView): void => {
        videos.replaceChildren(
            view === "list"
                ? videoRows(assets, remove)
                : videoCards(assets.map((asset) => host.renderCard(asset, (opener) => remove(asset, opener)))),
        );
    };
    const bar = el("div", "playlist-videos-bar");
    bar.append(text("h3", ct("videos")), viewSwitch(show));
    detail.append(bar, videos);
    show(readView());
    return detail;
}

function playlistHead(
    playlist: Playlist,
    assets: Asset[],
    nav: HTMLElement,
    status: HTMLElement,
    host: PageHost,
): HTMLElement {
    const head = el("header", "playlist-head");
    const facts = [countLabel(assets.length, "videos")];
    const seconds = assets.reduce((sum, asset) => sum + (visibleDurationSec(asset) ?? 0), 0);
    if (seconds > 0) facts.push(`${formatDuration(seconds)} ${ct("totalDuration")}`);

    const name = el("h2", "playlist-name", playlist.name);
    name.tabIndex = -1;
    const rename = button(ct("rename"), () => {
        void askPlaylistName({ title: ct("renamePlaylist"), value: playlist.name }).then(async (next) => {
            if (!next || next === playlist.name) return;
            try {
                await updatePlaylist(playlist.id, { name: next });
                host.refresh();
            } catch {
                status.textContent = ct("error");
            }
        });
    });
    rename.dataset.focusKey = "rename";
    const removePlaylist = button(ct("deletePlaylist"), (opener) => {
        void askDeletePlaylist(playlist.name, opener).then(async (confirmed) => {
            if (!confirmed) return;
            try {
                await deletePlaylist(playlist.id);
                const remaining = sortPlaylists(await listPlaylists());
                const next = remaining[0];
                if (readSetting(LAST_KEY) === playlist.id) {
                    if (next) writeSetting(LAST_KEY, next.id);
                    else clearSetting(LAST_KEY);
                }
                const nextRoute = next ? playlistRoute(next.id) : "/playlists";
                const here = readRoute();
                const currentId = here.path === "/playlists" ? here.params.get("id") : null;
                if ((next?.id ?? null) === currentId) host.refresh();
                else navigate(nextRoute);
            } catch {
                status.textContent = ct("error");
            }
        });
    });
    removePlaylist.dataset.focusKey = "delete";

    const actions = el("div", "playlist-actions");
    actions.append(...visibilityControls(playlist, nav, status), rename, removePlaylist, status);
    const copy = el("div", "playlist-head-copy");
    copy.append(el("p", "playlist-kind", ct("playlistKind")), name, text("p", facts.join(" · ")), actions);
    head.append(cover(assets), copy);
    return head;
}

function cover(assets: Asset[]): HTMLElement {
    const box = el("div", "playlist-cover");
    const first = assets.find((asset) => asset.hasPoster);
    box.append(first ? poster(first) : lucide(ICONS.playlist));
    return box;
}

function poster(asset: Asset): HTMLImageElement {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.src = `/api/assets/${asset.id}/poster`;
    return img;
}

function visibilityControls(playlist: Playlist, nav: HTMLElement, status: HTMLElement): HTMLElement[] {
    const caption = document.createElement("label");
    const select = document.createElement("select");
    select.id = "dashbase-playlist-visibility";
    select.className = "settings-select";
    caption.htmlFor = select.id;
    caption.textContent = ct("visibility");
    for (const [value, label] of [
        ["private", ct("visibilityPrivate")],
        ["unlisted", ct("visibilityUnlisted")],
        ["public", ct("visibilityPublic")],
    ] as const) {
        select.append(new Option(label, value));
    }
    const copyLink = button(ct("copyPublicLink"), () => {
        const url = appUrl(`/p/${encodeURIComponent(playlist.id)}`);
        void navigator.clipboard.writeText(url).then(
            () => {
                status.textContent = ct("publicLinkCopied");
            },
            () => {
                status.textContent = ct("error");
            },
        );
    });
    const showSaved = (): void => {
        select.value = playlist.visibility;
        copyLink.hidden = playlist.visibility === "private";
        nav.querySelector('[aria-current="page"] .playlist-nav-mark')?.replaceWith(visibilityMark(playlist.visibility));
    };
    showSaved();
    select.addEventListener("change", () => {
        const visibility = select.value as PlaylistVisibility;
        select.disabled = true;
        status.textContent = ct("saving");
        void updatePlaylist(playlist.id, { visibility })
            .then(
                () => {
                    playlist.visibility = visibility;
                    status.textContent = ct("saved");
                },
                () => {
                    status.textContent = ct("error");
                },
            )
            .finally(() => {
                select.disabled = false;
                select.focus();
                showSaved();
            });
    });
    const field = el("div", "playlist-visibility");
    field.append(caption, select);
    return [field, copyLink];
}

function viewSwitch(show: (view: VideoView) => void): HTMLElement {
    const group = el("div", "playlist-view-switch");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", ct("viewLabel"));
    const buttons = (["list", "grid"] as const).map((view) => {
        const node = iconAction(ct(view), ICONS[view], () => {
            writeSetting(VIEW_KEY, view);
            mark(view);
            show(view);
        });
        return { view, node };
    });
    const mark = (current: VideoView): void => {
        for (const { view, node } of buttons) node.setAttribute("aria-pressed", String(view === current));
    };
    mark(readView());
    group.append(...buttons.map(({ node }) => node));
    return group;
}

function videoCards(cards: HTMLElement[]): HTMLElement {
    const grid = el("div", "media-grid");
    grid.append(...cards);
    return grid;
}

function videoRows(assets: Asset[], onRemove: (asset: Asset, opener: HTMLElement) => void): HTMLElement {
    const list = el("ul", "playlist-rows");
    for (const asset of assets) list.append(videoRow(asset, (opener) => onRemove(asset, opener)));
    return list;
}

function videoRow(asset: Asset, onRemove: (opener: HTMLElement) => void): HTMLElement {
    const row = el("li", "playlist-row");
    const title = libraryTitle(asset.description) || asset.filename;
    const isReady = asset.status === "ready";
    const thumb = el("div", "playlist-row-thumb");
    thumb.append(asset.hasPoster ? poster(asset) : lucide(ICONS.play, true));

    const copy = el("div", "playlist-row-copy");
    // The link covers the row, so the whole row opens the video.
    const name = isReady ? el("a", "playlist-row-title", title) : el("span", "playlist-row-title", title);
    if (name instanceof HTMLAnchorElement) name.href = appHref(videoRoute(asset));
    name.title = title;
    const about = [title === asset.filename ? null : asset.filename, channelLabel(asset.channel)].filter(Boolean);
    copy.append(name);
    if (about.length > 0) copy.append(text("p", about.join(" · ")));

    const facts = el("div", "playlist-row-facts");
    const recorded = recordingDate(asset);
    const shownDuration = visibleDurationSec(asset);
    facts.append(
        text("span", recorded ? formatRecordedAt(recorded.toISOString()) : ""),
        text("span", shownDuration ? formatDuration(shownDuration) : ""),
        text("span", formatBytes(asset.byteSize)),
    );

    const actions = el("div", "playlist-row-actions");
    if (isReady) {
        actions.append(
            iconAction(ct("download"), ICONS.download, () => {
                navigate(`${videoRoute(asset)}&download=1`);
            }),
        );
    } else copy.append(text("p", asset.status === "failed" ? ct("failed") : ct("processing")));
    actions.append(iconAction(ct("removeFromPlaylist"), ICONS.close, onRemove));
    row.append(thumb, copy, facts, actions);
    return row;
}

function videoRoute(asset: Asset): string {
    return `/library?assets=${encodeURIComponent(asset.id)}`;
}

/**
 * Every change of the address builds the page anew. Carries the list position
 * and the keyboard focus over from the page that is about to be replaced.
 */
function keepPlace(page: HTMLElement): void {
    const old = document.querySelector<HTMLElement>(".playlists-page");
    const scrolled = old?.querySelector(".playlist-nav-list")?.scrollTop ?? 0;
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && old?.contains(focused) === true;
    const previous = old?.dataset.playlist !== page.dataset.playlist ? `playlist:${old?.dataset.playlist}` : null;
    window.setTimeout(() => {
        if (!page.isConnected) return;
        const list = page.querySelector(".playlist-nav-list");
        if (list) list.scrollTop = scrolled;
        const find = (key: string | null | undefined): HTMLElement | undefined =>
            [...page.querySelectorAll<HTMLElement>("[data-focus-key]")].find(
                (node) => key && node.dataset.focusKey === key && node.checkVisibility(),
            );
        const current = page.querySelector(".playlist-nav-list [aria-current]") ?? find(previous);
        current?.scrollIntoView({ block: "nearest" });
        if (!hadFocus) return;
        const next =
            find(focused.dataset.focusKey) ?? find(previous) ?? page.querySelector<HTMLElement>(".playlist-name");
        next?.focus({ preventScroll: true });
    }, 0);
}

function statusLine(): HTMLElement {
    const line = el("p", "playlist-status");
    line.setAttribute("role", "status");
    return line;
}

function readView(): VideoView {
    return readSetting(VIEW_KEY) === "grid" ? "grid" : "list";
}

function readSetting(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function writeSetting(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Private windows can refuse storage; the page then uses its defaults.
    }
}

function clearSetting(key: string): void {
    try {
        localStorage.removeItem(key);
    } catch {
        // Same storage limits as writeSetting.
    }
}
