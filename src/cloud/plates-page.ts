import { type Asset, formatDuration, formatRecordedAt, libraryTitle, recordingDate } from "./asset-display.js";
import { visibleDurationSec } from "./visible-cut.js";
import { ApiError, api } from "./api.js";
import { channelLabel, countLabel, ct, formatBytes } from "./copy.js";
import { buttonLink, el, ICONS, iconAction, lucide, text } from "./elements.js";
import { appHref, navigate } from "./navigation.js";
import { pageEmpty } from "./page-empty.js";
import { plateBadge, plateCountryName } from "./plate-badge.js";
import { plateMatchesQuery } from "./plate-search.js";
import { readRoute } from "./routes.js";
import "./playlists-page.css";
import "./plate-badge.css";
import "./plates-page.css";

export interface PlateSummary {
    key: string;
    number: string;
    country: string | null;
    city: string | null;
    regionCode?: string | null;
    regionName?: string | null;
    parentRegion?: string | null;
    confidence: number;
    assetCount: number;
    readingCount: number;
}

interface PageHost {
    renderCard: (asset: Asset) => HTMLElement;
    refresh: () => void;
}

type VideoView = "list" | "grid";

const VIEW_KEY = "dashbase-plate-view";
const LAST_KEY = "dashbase-plate-last";
const QUERY_KEY = "dashbase-plates-q";
const NARROW = "(max-width: 800px)";

/** Plates on the left, the videos of the open plate beside them. */
export async function platesPage(selectedKey: string | null, host: PageHost): Promise<HTMLElement> {
    const listed = await api<{ plates: PlateSummary[] }>("/api/plates");
    const plates = listed.plates;
    const page = el("section", "page plates-page");
    if (plates.length === 0) {
        page.classList.add("is-empty");
        page.append(
            text("h1", ct("plates")),
            pageEmpty({
                title: ct("emptyPlatesTitle"),
                hint: ct("emptyPlatesHint"),
                action: buttonLink(appHref("/library"), ct("library"), "primary"),
            }),
        );
        return page;
    }

    const query = readQuery();
    const visible = plates.filter((plate) => plateMatchesQuery(plate, query));
    const openKey = selectedKey ?? openDefault(visible);
    const active = plates.find((item) => item.key === openKey) ?? null;
    const assets = active ? await loadVideos(active.key) : [];
    if (active) writeSetting(LAST_KEY, active.key);

    page.dataset.screen = openKey ? "detail" : "index";
    page.dataset.playlist = openKey ?? "";
    page.dataset.plate = openKey ?? "";
    const nav = plateNav(visible, plates.length, active, query, host);
    const main = el("div", "playlist-main plate-main");
    main.append(backLink());
    if (active) main.append(plateDetail(active, assets, host));
    else {
        main.append(
            openKey
                ? pageEmpty({ title: ct("plateMissingTitle"), hint: ct("plateMissingHint") })
                : pageEmpty({
                      title: visible.length === 0 ? ct("emptyPlateSearchTitle") : ct("selectPlateTitle"),
                      hint: visible.length === 0 ? ct("emptyPlateSearchHint") : ct("selectPlate"),
                  }),
        );
    }
    page.append(nav, main);
    keepPlace(page);
    return page;
}

function openDefault(plates: PlateSummary[]): string | null {
    if (window.matchMedia(NARROW).matches) return null;
    const last = readSetting(LAST_KEY);
    const id = (plates.find((item) => item.key === last) ?? plates[0])?.key ?? null;
    const now = readRoute();
    if (id && now.path === "/plates" && !now.params.get("key")) {
        history.replaceState(null, "", appHref(plateRoute(id)));
    }
    return id;
}

async function loadVideos(key: string): Promise<Asset[]> {
    try {
        const data = await api<{ assets: Asset[] }>(`/api/plates/${encodeURIComponent(key)}/assets`);
        return data.assets;
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) return [];
        throw err;
    }
}

function plateRoute(key: string): string {
    return `/plates?key=${encodeURIComponent(key)}`;
}

function plateNav(
    visible: PlateSummary[],
    total: number,
    active: PlateSummary | null,
    query: string,
    host: PageHost,
): HTMLElement {
    const nav = el("nav", "playlist-nav plate-nav");
    nav.setAttribute("aria-label", ct("plates"));
    const search = document.createElement("input");
    search.type = "search";
    search.className = "library-search plate-search";
    search.placeholder = ct("searchPlates");
    search.value = query;
    search.setAttribute("aria-label", ct("searchPlates"));
    search.dataset.focusKey = "search";
    search.addEventListener("input", () => {
        writeQuery(search.value);
        host.refresh();
    });
    const list = el("ul", "playlist-nav-list plate-nav-list");
    for (const item of visible) {
        const link = el("a", "playlist-nav-link plate-nav-link");
        link.href = appHref(plateRoute(item.key));
        link.title = item.number;
        link.dataset.focusKey = `plate:${item.key}`;
        if (item.key === active?.key) link.setAttribute("aria-current", "page");
        link.setAttribute("aria-label", plateAccessibleName(item));
        link.append(plateBadge(faceOf(item)));
        const row = el("li", "");
        row.append(link);
        list.append(row);
    }
    if (visible.length === 0 && total > 0) {
        list.append(text("li", ct("emptyPlateSearchTitle")));
    }
    nav.append(text("h1", ct("plates")), search, list);
    return nav;
}

function faceOf(plate: PlateSummary): PlateSummary {
    return plate.city || !plate.regionName ? plate : { ...plate, city: plate.regionName };
}

function plateAccessibleName(plate: PlateSummary): string {
    return [plate.number, plateCountryName(plate.country), faceOf(plate).city].filter(Boolean).join(", ");
}

function backLink(): HTMLElement {
    const link = el("a", "playlist-back plate-back", ct("allPlates"));
    link.href = appHref("/plates");
    link.prepend(lucide(ICONS.chevronLeft));
    return link;
}

function plateDetail(plate: PlateSummary, assets: Asset[], host: PageHost): HTMLElement {
    const detail = el("article", "playlist-detail plate-detail");
    detail.append(plateHead(plate, assets));
    if (assets.length === 0) {
        detail.append(
            pageEmpty({
                title: ct("plateMissingTitle"),
                hint: ct("plateMissingHint"),
                action: buttonLink(appHref("/plates"), ct("allPlates"), "primary"),
            }),
        );
        return detail;
    }

    const videos = el("div", "");
    const show = (view: VideoView): void => {
        videos.replaceChildren(
            view === "list" ? videoRows(assets) : videoCards(assets.map((asset) => host.renderCard(asset))),
        );
    };
    const bar = el("div", "playlist-videos-bar");
    bar.append(text("h3", ct("videos")), viewSwitch(show));
    detail.append(bar, videos);
    show(readView());
    return detail;
}

function plateHead(plate: PlateSummary, assets: Asset[]): HTMLElement {
    const head = el("header", "playlist-head plate-head");
    const facts = [countLabel(assets.length, "videos")];
    const seconds = assets.reduce((sum, asset) => sum + (visibleDurationSec(asset) ?? 0), 0);
    if (seconds > 0) facts.push(`${formatDuration(seconds)} ${ct("totalDuration")}`);
    const name = el("h2", "playlist-name plate-name", plate.number);
    name.tabIndex = -1;
    const copy = el("div", "playlist-head-copy");
    copy.append(el("p", "playlist-kind", ct("plateKind")), name, text("p", facts.join(" · ")));
    const cover = el("div", "playlist-cover plate-cover");
    cover.append(plateBadge(faceOf(plate), "detail"));
    head.append(cover, copy);
    return head;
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

function videoRows(assets: Asset[]): HTMLElement {
    const list = el("ul", "playlist-rows");
    for (const asset of assets) list.append(videoRow(asset));
    return list;
}

function videoRow(asset: Asset): HTMLElement {
    const row = el("li", "playlist-row");
    const title = libraryTitle(asset.description) || asset.filename;
    const isReady = asset.status === "ready";
    const thumb = el("div", "playlist-row-thumb");
    thumb.append(asset.hasPoster ? poster(asset) : lucide(ICONS.play, true));

    const copy = el("div", "playlist-row-copy");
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
    row.append(thumb, copy, facts, actions);
    return row;
}

function poster(asset: Asset): HTMLImageElement {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.src = `/api/assets/${asset.id}/poster`;
    return img;
}

function videoRoute(asset: Asset): string {
    return `/library?assets=${encodeURIComponent(asset.id)}`;
}

function keepPlace(page: HTMLElement): void {
    const old = document.querySelector<HTMLElement>(".plates-page");
    const scrolled = old?.querySelector(".playlist-nav-list")?.scrollTop ?? 0;
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && old?.contains(focused) === true;
    const previous = old?.dataset.plate !== page.dataset.plate ? `plate:${old?.dataset.plate}` : null;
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
        const next = find(focused.dataset.focusKey) ?? find(previous) ?? page.querySelector<HTMLElement>(".plate-name");
        next?.focus({ preventScroll: true });
    }, 0);
}

function readView(): VideoView {
    return readSetting(VIEW_KEY) === "grid" ? "grid" : "list";
}

function readQuery(): string {
    try {
        return sessionStorage.getItem(QUERY_KEY) ?? "";
    } catch {
        return "";
    }
}

function writeQuery(value: string): void {
    try {
        sessionStorage.setItem(QUERY_KEY, value);
    } catch {
        // Private windows can refuse storage; the page then keeps the typed query only in the field.
    }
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
