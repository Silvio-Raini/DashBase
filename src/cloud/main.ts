import "maplibre-gl/dist/maplibre-gl.css";
import { matchFilenameTime } from "../parsers/filename/index.js";
import { formatMonthYear } from "../ui/date-format.js";
import { formatDayHeading } from "../ui/format.js";
import { ApiError, api } from "./api.js";
import { channelLabel, cloudLang, ct, formatBytes } from "./copy.js";
import { closeRouteMap, openRouteMap } from "./route-map.js";
import {
    createStoragePathHelp,
    fetchStoragePath,
    saveStoragePathWithMigrateUi,
    storagePathMessage,
    storagePathPlaceholder,
    storagePathsDiffer,
} from "./storage-path.js";
import { createPlaylistFromPrompt, listPlaylists } from "./playlists.js";
import { enqueueUploads } from "./upload-tray.js";
import "./styles.css";

interface Asset {
    id: string;
    filename: string;
    status: "uploading" | "processing" | "ready" | "failed";
    byteSize: number;
    contentType: string;
    recordedAt: string | null;
    createdAt?: string;
    channel: string | null;
    hasGps: boolean;
    hasPoster: boolean;
    tripId: string | null;
    error: string | null;
    durationSec: number | null;
    description?: string;
    reviewStatus?: "pending" | "approved";
    kind?: string;
}

interface DayGroup {
    key: string;
    year: number;
    month: number;
    day: number;
    assets: Asset[];
}

interface MonthGroup {
    key: string;
    year: number;
    month: number;
    days: DayGroup[];
}

interface Me {
    id: string;
    email: string;
    displayName: string;
    storageQuotaBytes: number;
    storageUsedBytes: number;
}

let root: HTMLElement | null = null;
let standalone = false;
let listening = false;
let settingsPanelsWired = false;

export interface CloudRoute {
    path: string;
    params: URLSearchParams;
}

export function readCloudRoute(): CloudRoute {
    return parseHash();
}

export function startCloudApp(host: HTMLElement, options?: { standalone?: boolean }): void {
    root = host;
    standalone = options?.standalone ?? false;
    if (standalone) {
        document.documentElement.lang = cloudLang();
        document.title = "DashBase";
    }
    if (!listening) {
        listening = true;
        window.addEventListener("hashchange", () => {
            void render();
        });
    }
    void render();
    if (!settingsPanelsWired) {
        const account = document.getElementById("settings-account-body");
        const storage = document.getElementById("settings-storage-body");
        if (account || storage) {
            settingsPanelsWired = true;
            const refresh = (): void => {
                if (account) fillAccountSettings(account);
                if (storage) fillStorageSettings(storage);
            };
            document.getElementById("settings-btn")?.addEventListener("click", refresh);
            refresh();
        }
    }
}

async function render(): Promise<void> {
    const { path, params } = parseHash();
    if (path === "" || path === "/editor" || path === "/pending") return;
    // The host opens the editor for this hash; the grid stays under plain #/library.
    if (path === "/library" && (params.get("assets") ?? "").trim()) return;
    if (path.startsWith("/s/")) {
        await renderShare(decodeURIComponent(path.slice(3)));
        return;
    }
    let me: Me | null = null;
    try {
        me = await api<Me>("/api/me");
    } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 401) {
            renderMessage(message(err));
            return;
        }
    }
    if (!me) {
        renderAuth();
        return;
    }
    const page = path === "/" ? "/dashboard" : path;
    shell(await pageBody(me, page, params));
}

function shell(body: HTMLElement): void {
    closeRouteMap();
    const host = must(root);
    host.replaceChildren();
    const layout = el("div", "shell");
    const main = el("main", "main");
    main.append(body);
    layout.append(main);
    host.append(layout);
}

async function pageBody(me: Me, page: string, params: URLSearchParams): Promise<HTMLElement> {
    if (page === "/library") return libraryPage();
    if (page === "/playlists") return playlistsPage(params.get("id"));
    if (page === "/map") return mapPage();
    return dashboardPage(me);
}

async function dashboardPage(me: Me): Promise<HTMLElement> {
    const summary = await api<{
        videos: number;
        bytes: number;
        trips: number;
        favorites: number;
        recent: Asset[];
    }>("/api/me/summary");
    const notifications = await api<{
        notifications: {
            id: string;
            kind: string;
            payload: { filename?: string };
            createdAt: string;
        }[];
    }>("/api/notifications");
    const page = el("section", "page");
    page.append(
        workspaceHead(
            ct("dashboard"),
            `${summary.videos} ${ct("videos")} · ${formatBytes(summary.bytes)} / ${formatBytes(me.storageQuotaBytes)} · ${summary.trips} ${ct("tripCount")}`,
        ),
    );
    page.append(assetList(summary.recent));
    if (summary.recent.length === 0) page.append(text("p", ct("emptyLibrary")));
    page.append(text("h2", ct("activity")));
    const list = el("ul", "activity");
    if (notifications.notifications.length === 0) list.append(text("li", "—"));
    for (const item of notifications.notifications.slice(0, 8)) {
        list.append(text("li", `${item.kind} · ${item.payload.filename ?? ""}`));
    }
    page.append(list);
    return page;
}

async function libraryPage(): Promise<HTMLElement> {
    const page = el("section", "page library-page");
    const head = el("div", "library-toolbar");
    const title = text("h1", ct("library"));
    const search = document.createElement("input");
    search.type = "search";
    search.className = "library-search";
    search.placeholder = ct("search");
    search.value = sessionStorage.getItem("dashbase-q") ?? "";
    search.setAttribute("aria-label", ct("search"));
    const view = sessionStorage.getItem("dashbase-view") === "list" ? "list" : "grid";
    const files = document.createElement("input");
    files.type = "file";
    files.multiple = true;
    files.hidden = true;
    const folder = document.createElement("input");
    folder.type = "file";
    folder.multiple = true;
    folder.hidden = true;
    folder.setAttribute("webkitdirectory", "");
    folder.setAttribute("directory", "");
    const tools = el("div", "library-tools");
    tools.append(
        iconAction(ct("uploadFiles"), ICONS.upload, () => files.click()),
        iconAction(ct("uploadFolder"), ICONS.folderUp, () => folder.click()),
        iconAction(view === "grid" ? ct("list") : ct("grid"), view === "grid" ? ICONS.list : ICONS.grid, () => {
            sessionStorage.setItem("dashbase-view", view === "grid" ? "list" : "grid");
            void render();
        }),
        files,
        folder,
    );
    head.append(title, search, tools);
    page.append(head);

    const drop = el("div", "library-drop");
    drop.append(text("p", ct("drop")));
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.hidden = true;
    drop.append(input);
    drop.addEventListener("click", () => input.click());
    drop.addEventListener("dragover", (event) => {
        event.preventDefault();
        drop.classList.add("hot");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("hot"));
    drop.addEventListener("drop", (event) => {
        event.preventDefault();
        drop.classList.remove("hot");
        enqueueUploads([...(event.dataTransfer?.files ?? [])]);
    });
    input.addEventListener("change", () => {
        enqueueUploads([...(input.files ?? [])]);
        input.value = "";
    });
    files.addEventListener("change", () => {
        enqueueUploads([...(files.files ?? [])]);
        files.value = "";
    });
    folder.addEventListener("change", () => {
        enqueueUploads([...(folder.files ?? [])]);
        folder.value = "";
    });
    page.append(drop);
    search.addEventListener("change", () => {
        sessionStorage.setItem("dashbase-q", search.value);
        void render();
    });
    const data = await api<{ assets: Asset[] }>(
        `/api/assets?surface=library&sort=recorded&order=desc&q=${encodeURIComponent(search.value)}`,
    );
    page.append(groupedAssetList(data.assets, view));
    if (data.assets.length === 0) page.append(text("p", ct("emptyLibrary")));
    if (data.assets.some((asset) => asset.status === "processing")) scheduleLibraryRefresh();
    return page;
}

let libraryRefreshTimer = 0;

/** Approved clips render on the worker; poll until they turn ready. */
function scheduleLibraryRefresh(): void {
    window.clearTimeout(libraryRefreshTimer);
    libraryRefreshTimer = window.setTimeout(() => {
        const { path, params } = parseHash();
        if (path === "/library" && !(params.get("assets") ?? "").trim()) void render();
    }, 5000);
}

async function playlistsPage(selectedId: string | null): Promise<HTMLElement> {
    const page = el("section", "page playlists-page");
    const head = el("div", "playlists-toolbar");
    head.append(text("h1", ct("collections")));
    head.append(
        button(ct("newCollection"), () => {
            void createPlaylistFromPrompt().then((created) => {
                if (!created) return;
                location.hash = `/playlists?id=${encodeURIComponent(created.id)}`;
            });
        }),
    );
    page.append(head);

    const playlists = await listPlaylists();
    if (playlists.length === 0) {
        page.append(text("p", ct("noPlaylists")));
        return page;
    }

    const active = playlists.find((item) => item.id === selectedId) ?? null;
    const list = el("div", "playlist-index");
    for (const item of playlists) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "playlist-index-row";
        if (active?.id === item.id) row.setAttribute("aria-current", "true");
        row.textContent = item.name;
        row.addEventListener("click", () => {
            location.hash = `/playlists?id=${encodeURIComponent(item.id)}`;
        });
        list.append(row);
    }
    page.append(list);

    if (!active) {
        page.append(text("p", ct("selectPlaylist")));
        return page;
    }

    const detail = el("section", "playlist-detail");
    detail.append(text("h2", active.name));
    const visibilityRow = el("div", "playlist-visibility");
    visibilityRow.append(text("span", ct("visibility")));
    const visibility = document.createElement("select");
    visibility.className = "library-playlist";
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
    visibility.value = active.visibility ?? "private";
    const visibilityStatus = text("p", "");
    visibilityStatus.hidden = true;
    const copyLink = button(ct("copyPublicLink"), () => {
        const url = `${location.origin}${location.pathname}#/p/${encodeURIComponent(active.id)}`;
        void navigator.clipboard.writeText(url).then(
            () => {
                visibilityStatus.hidden = false;
                visibilityStatus.textContent = ct("publicLinkCopied");
            },
            () => {
                visibilityStatus.hidden = false;
                visibilityStatus.textContent = ct("error");
            },
        );
    });
    copyLink.hidden = visibility.value === "private";
    visibility.addEventListener("change", () => {
        copyLink.hidden = visibility.value === "private";
        visibilityStatus.hidden = false;
        visibilityStatus.textContent = ct("saving");
        void api(`/api/collections/${active.id}`, {
            method: "PATCH",
            body: JSON.stringify({ visibility: visibility.value }),
        })
            .then(() => {
                visibilityStatus.textContent = ct("saved");
            })
            .catch(() => {
                visibilityStatus.textContent = ct("error");
            });
    });
    visibilityRow.append(visibility, copyLink);
    detail.append(visibilityRow, visibilityStatus);
    const data = await api<{ assets: Asset[] }>(
        `/api/assets?surface=library&sort=recorded&order=desc&collectionId=${encodeURIComponent(active.id)}`,
    );
    if (data.assets.length === 0) detail.append(text("p", ct("emptyPlaylist")));
    else detail.append(assetList(data.assets, "grid"));
    page.append(detail);
    return page;
}

function assetList(assets: Asset[], view: "grid" | "list" = "grid"): HTMLElement {
    const wrap = el("div", view === "grid" ? "media-grid" : "media-list");
    for (const asset of assets) wrap.append(mediaCard(asset, view));
    return wrap;
}

function groupedAssetList(assets: Asset[], view: "grid" | "list"): HTMLElement {
    const wrap = el("div", "media-groups");
    const collapsed = readCollapsedGroups();
    for (const month of groupAssetsByDate(assets)) {
        const monthSection = el("section", "media-month");
        monthSection.dataset.groupKey = month.key;
        const monthBody = el("div", "media-month-body");
        const monthCount = month.days.reduce((sum, day) => sum + day.assets.length, 0);
        monthSection.append(
            groupToggle(
                month.key,
                month.key === "unknown" ? ct("unknownDate") : formatMonthYear(month.year, month.month),
                String(monthCount),
                collapsed.has(month.key),
                monthSection,
            ),
            monthBody,
        );
        if (collapsed.has(month.key)) monthSection.classList.add("is-collapsed");

        if (month.key === "unknown") {
            const dayBody = el("div", view === "grid" ? "media-grid" : "media-list");
            for (const day of month.days) for (const asset of day.assets) dayBody.append(mediaCard(asset, view));
            monthBody.append(dayBody);
        } else {
            for (const day of month.days) {
                const daySection = el("section", "media-day");
                daySection.dataset.groupKey = day.key;
                const dayBody = el("div", view === "grid" ? "media-grid" : "media-list");
                for (const asset of day.assets) dayBody.append(mediaCard(asset, view));
                const heading = formatDayHeading(day.year, day.month, day.day);
                const label = heading.relative ?? heading.date;
                const detail = heading.relative ? heading.date : "";
                daySection.append(
                    groupToggle(day.key, label, String(day.assets.length), collapsed.has(day.key), daySection, detail),
                    dayBody,
                );
                if (collapsed.has(day.key)) daySection.classList.add("is-collapsed");
                monthBody.append(daySection);
            }
        }
        wrap.append(monthSection);
    }
    return wrap;
}

function groupToggle(
    key: string,
    label: string,
    count: string,
    collapsed: boolean,
    section: HTMLElement,
    detail = "",
): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "media-group-toggle";
    button.setAttribute("aria-expanded", collapsed ? "false" : "true");
    const caret = lucide(["m6 9 6 6 6-6"]);
    caret.classList.add("media-group-caret");
    const title = el("span", "media-group-label", label);
    button.append(caret, title);
    if (detail) button.append(el("span", "media-group-detail", detail));
    button.append(el("span", "media-group-count", count));
    button.addEventListener("click", () => {
        const next = !section.classList.contains("is-collapsed");
        section.classList.toggle("is-collapsed", next);
        button.setAttribute("aria-expanded", next ? "false" : "true");
        writeCollapsedGroup(key, next);
    });
    return button;
}

function groupAssetsByDate(assets: Asset[]): MonthGroup[] {
    const sorted = [...assets].sort((a, b) => assetTime(b) - assetTime(a));
    const months = new Map<string, MonthGroup>();
    for (const asset of sorted) {
        const date = recordingDate(asset);
        const valid = date != null;
        const year = valid ? date.getFullYear() : 0;
        const month = valid ? date.getMonth() : 0;
        const day = valid ? date.getDate() : 0;
        const monthKey = valid ? `${year}-${String(month + 1).padStart(2, "0")}` : "unknown";
        const dayKey = valid
            ? `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
            : "unknown";
        let monthGroup = months.get(monthKey);
        if (!monthGroup) {
            monthGroup = { key: monthKey, year, month, days: [] };
            months.set(monthKey, monthGroup);
        }
        let dayGroup = monthGroup.days.find((entry) => entry.key === dayKey);
        if (!dayGroup) {
            dayGroup = { key: dayKey, year, month, day, assets: [] };
            monthGroup.days.push(dayGroup);
        }
        dayGroup.assets.push(asset);
    }
    return [...months.values()];
}

/** Library day groups use the recording clock, never the upload time. */
function recordingDate(asset: Asset): Date | null {
    if (asset.recordedAt) {
        const parsed = new Date(asset.recordedAt);
        if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    const fromName = matchFilenameTime({
        file: new File([], asset.filename),
        relativePath: asset.filename,
    }).value;
    return fromName;
}

function assetTime(asset: Asset): number {
    const date = recordingDate(asset);
    return date ? date.getTime() : 0;
}

const COLLAPSED_KEY = "dashbase-library-collapsed";

function readCollapsedGroups(): Set<string> {
    try {
        const raw = sessionStorage.getItem(COLLAPSED_KEY);
        const parsed = raw ? (JSON.parse(raw) as unknown) : [];
        return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
    } catch {
        return new Set();
    }
}

function writeCollapsedGroup(key: string, collapsed: boolean): void {
    const next = readCollapsedGroups();
    if (collapsed) next.add(key);
    else next.delete(key);
    sessionStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
}

function mediaCard(asset: Asset, view: "grid" | "list"): HTMLElement {
    const card = el("article", view === "list" ? "media-card media-card--list" : "media-card");
    const thumb = el("div", "media-thumb");
    if (asset.hasPoster) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = `/api/assets/${asset.id}/poster`;
        thumb.append(img);
    } else {
        thumb.append(el("div", "poster-fallback", channelLabel(asset.channel) ?? "●"));
    }

    const chips = el("div", "media-chips");
    if (asset.status !== "ready") chips.append(chip(statusLabel(asset.status)));
    if (asset.hasGps) chips.append(chip("GPS"));
    if (asset.durationSec != null && asset.durationSec > 0) {
        const duration = chip(formatDuration(asset.durationSec));
        duration.classList.add("media-duration");
        chips.append(duration);
    }
    thumb.append(chips);

    const title = libraryTitle(asset.description) || asset.filename;
    const metaBits = [formatBytes(asset.byteSize)];
    const angle = channelLabel(asset.channel);
    if (angle) metaBits.push(angle);
    const recorded = recordingDate(asset);
    if (recorded) metaBits.push(formatRecordedAt(recorded.toISOString()));
    const copy = el("div", "media-copy");
    copy.append(text("h3", title));
    copy.append(text("p", metaBits.join(" · ")));
    if (title !== asset.filename) {
        copy.append(text("p", asset.filename));
    }
    thumb.append(copy);

    const actions = el("div", "media-actions");
    if (asset.status === "ready") {
        actions.append(
            iconAction(ct("openEditor"), ICONS.play, () => {
                location.hash = `/library?assets=${encodeURIComponent(asset.id)}`;
            }),
            iconAction(ct("download"), ICONS.download, () => {
                location.hash = `/library?assets=${encodeURIComponent(asset.id)}&download=1`;
            }),
            iconAction(ct("editDetails"), ICONS.pencil, () => {
                void editDetails(card, asset);
            }),
        );
    }
    actions.append(
        iconAction(ct("remove"), ICONS.trash, () => {
            card.remove();
            void api(`/api/assets/${asset.id}`, { method: "DELETE" }).then(
                () => render(),
                () => render(),
            );
        }),
    );
    thumb.append(actions);

    if (asset.status === "ready") {
        thumb.tabIndex = 0;
        thumb.setAttribute("role", "button");
        thumb.setAttribute("aria-label", `${ct("openEditor")}: ${title}`);
        const open = (): void => {
            location.hash = `/library?assets=${encodeURIComponent(asset.id)}`;
        };
        thumb.addEventListener("click", (event) => {
            if ((event.target as HTMLElement | null)?.closest(".media-actions")) return;
            open();
        });
        thumb.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            open();
        });
    }

    card.append(thumb);
    return card;
}

function chip(label: string): HTMLElement {
    return el("span", "media-chip", label);
}

/** Library cards use the first paragraph of description as the title. */
function libraryTitle(description: string | null | undefined): string {
    const text = description?.trim() ?? "";
    if (!text) return "";
    const split = text.indexOf("\n\n");
    return (split >= 0 ? text.slice(0, split) : text).trim();
}

function formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    return `${minutes}:${String(secs).padStart(2, "0")}`;
}

function formatRecordedAt(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(cloudLang() === "de" ? "de-DE" : "en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
    }).format(date);
}

const ICONS = {
    upload: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M17 8l-5-5-5 5", "M12 3v12"],
    folderUp: [
        "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9l-.81-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
        "M12 10v6",
        "m9 13 3-3 3 3",
    ],
    grid: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"],
    list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
    play: ["M8 5v14l11-7z"],
    download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
    pencil: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"],
    trash: ["M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"],
    check: ["M20 6 9 17l-5-5"],
} as const;

function iconAction(label: string, paths: readonly string[], onClick: () => void): HTMLButtonElement {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "icon-action";
    node.title = label;
    node.setAttribute("aria-label", label);
    node.append(lucide(paths, paths === ICONS.play));
    node.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick();
    });
    return node;
}

function lucide(paths: readonly string[], filled = false): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", filled ? "currentColor" : "none");
    svg.setAttribute("stroke", filled ? "none" : "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.append(path);
    }
    return svg;
}

let accountToken = 0;
let storageToken = 0;

function fillStorageSettings(host: HTMLElement): void {
    const token = ++storageToken;
    host.replaceChildren();
    const storagePath = document.createElement("input");
    storagePath.type = "text";
    storagePath.autocomplete = "off";
    storagePath.spellcheck = false;
    storagePath.placeholder = storagePathPlaceholder();
    host.append(label(ct("storagePathLabel"), storagePath));
    host.append(text("p", ct("storagePathHint")));
    host.append(text("p", ct("storagePathMigrateNotice")));
    host.append(createStoragePathHelp(false));
    host.append(text("p", ct("storagePathRestartHint")));
    const storageError = text("p", "");
    storageError.hidden = true;
    host.append(storageError);
    let currentStoragePath = "";
    void fetchStoragePath()
        .then((pathValue) => {
            if (token !== storageToken) return;
            currentStoragePath = pathValue ?? "";
            storagePath.value = currentStoragePath;
        })
        .catch((err: unknown) => {
            if (token !== storageToken) return;
            host.replaceChildren();
            if (err instanceof ApiError && err.status === 401) host.append(link("#/login", ct("login")));
            else host.append(text("p", message(err)));
        });
    host.append(
        modalButton(ct("storagePathSave"), () => {
            if (token !== storageToken) return;
            storageError.hidden = true;
            const willMove = storagePathsDiffer(currentStoragePath, storagePath.value);
            void saveStoragePathWithMigrateUi(storagePath.value, { expectMigrate: willMove })
                .then((saved) => {
                    if (token !== storageToken) return;
                    currentStoragePath = saved.path;
                    storagePath.value = saved.path;
                })
                .catch((err: unknown) => {
                    if (token !== storageToken) return;
                    storageError.textContent = storagePathMessage(err);
                    storageError.hidden = false;
                });
        }),
    );
}

function fillAccountSettings(host: HTMLElement): void {
    const token = ++accountToken;
    void api<Me>("/api/me")
        .then((me) => {
            if (token !== accountToken) return;
            host.replaceChildren();
            host.append(text("p", me.email));
            const name = document.createElement("input");
            name.value = me.displayName;
            name.autocomplete = "name";
            host.append(label(ct("name"), name));
            host.append(
                modalButton(ct("save"), () => {
                    void api("/api/me", {
                        method: "PATCH",
                        body: JSON.stringify({ displayName: name.value }),
                    }).then(() => fillAccountSettings(host));
                }),
            );
            host.append(
                text("p", `${ct("quota")}: ${formatBytes(me.storageUsedBytes)} / ${formatBytes(me.storageQuotaBytes)}`),
            );
            host.append(text("p", ct("passwordEnvHint")));
            host.append(modalButton(ct("logout"), () => void logout()));
            const sessions = el("div", "");
            host.append(text("p", ct("sessions")), sessions);
            void api<{
                sessions: { id: string; userAgent: string | null; current: boolean }[];
            }>("/api/me/sessions").then((data) => {
                sessions.replaceChildren();
                for (const session of data.sessions) {
                    const row = el("div", "row");
                    row.append(text("span", session.userAgent || session.id));
                    if (!session.current) {
                        row.append(
                            modalButton(ct("revoke"), () => {
                                void api(`/api/me/sessions/${session.id}`, { method: "DELETE" }).then(() =>
                                    fillAccountSettings(host),
                                );
                            }),
                        );
                    }
                    sessions.append(row);
                }
            });
        })
        .catch((err: unknown) => {
            if (token !== accountToken) return;
            host.replaceChildren();
            if (err instanceof ApiError && err.status === 401) host.append(link("#/login", ct("login")));
            else host.append(text("p", message(err)));
        });
}

function renderAuth(): void {
    const host = must(root);
    host.replaceChildren();
    const card = el("form", "auth");
    card.append(text("h1", ct("login")));
    const email = document.createElement("input");
    email.type = "email";
    email.required = true;
    email.autocomplete = "username";
    const password = document.createElement("input");
    password.type = "password";
    password.minLength = 8;
    password.required = true;
    password.autocomplete = "current-password";
    card.append(label(ct("email"), email), label(ct("password"), password));
    const note = text("p", ct("loginEnvHint"));
    card.append(note);
    card.addEventListener("submit", (event) => {
        event.preventDefault();
        void submitAuth(email.value, password.value, note);
    });
    card.append(el("button", "button", ct("submitLogin")));
    const last = card.lastElementChild;
    if (last instanceof HTMLButtonElement) last.type = "submit";
    host.append(card);
}

async function submitAuth(email: string, password: string, note: HTMLElement): Promise<void> {
    try {
        await api("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({ email, password }),
        });
        location.hash = "/dashboard";
    } catch (err) {
        note.textContent = message(err);
    }
}

async function renderShare(token: string): Promise<void> {
    const host = must(root);
    host.replaceChildren();
    const page = el("section", "auth");
    page.append(text("h1", ct("viewer")));
    try {
        const data = await api<{
            passwordRequired?: boolean;
            share?: {
                allowDownload: boolean;
                assets: {
                    id: string;
                    filename: string;
                    contentType: string;
                    trimStartSec?: number | null;
                    trimEndSec?: number | null;
                }[];
            };
        }>(`/api/public/shares/${encodeURIComponent(token)}`);
        if (data.passwordRequired) {
            const password = document.createElement("input");
            password.type = "password";
            page.append(label(ct("password"), password));
            page.append(
                button(ct("unlock"), () => {
                    void api(`/api/public/shares/${encodeURIComponent(token)}/unlock`, {
                        method: "POST",
                        body: JSON.stringify({ password: password.value }),
                    }).then(() => render());
                }),
            );
        } else {
            page.append(text("p", ct("downloadNotProtection")));
            for (const asset of data.share?.assets ?? []) {
                if (asset.contentType.startsWith("video/")) {
                    const video = document.createElement("video");
                    video.controls = true;
                    video.playsInline = true;
                    video.src = `/api/public/shares/${encodeURIComponent(token)}/assets/${asset.id}`;
                    const start = asset.trimStartSec;
                    const end = asset.trimEndSec;
                    if (start != null && end != null && end - start >= 0.2) {
                        const clamp = (): void => {
                            if (video.currentTime < start - 0.05) video.currentTime = start;
                            if (video.currentTime > end) {
                                video.currentTime = end;
                                video.pause();
                            }
                        };
                        video.addEventListener("loadedmetadata", clamp);
                        video.addEventListener("timeupdate", clamp);
                        video.addEventListener("seeked", clamp);
                    }
                    page.append(text("h2", asset.filename), video);
                } else {
                    page.append(text("p", asset.filename));
                }
                if (data.share?.allowDownload) {
                    const linkEl = el("a", "button", ct("download"));
                    linkEl.href = `/api/public/shares/${encodeURIComponent(token)}/assets/${asset.id}?download=1`;
                    page.append(linkEl);
                }
            }
        }
    } catch (err) {
        page.append(text("p", message(err)));
    }
    host.append(page);
}

async function mapPage(): Promise<HTMLElement> {
    const page = el("section", "page map-page");
    const data = await api<{ tracks: { assetId: string; filename: string; points: { lat: number; lon: number }[] }[] }>(
        "/api/tracks",
    );
    if (data.tracks.length === 0) {
        page.append(text("h1", ct("map")), text("p", ct("emptyLibrary")));
        return page;
    }
    const host = el("div", "route-map");
    page.append(host);
    window.setTimeout(() => {
        if (!host.isConnected) return;
        openRouteMap(host, data.tracks);
    }, 0);
    return page;
}

async function editDetails(card: HTMLElement, asset: Asset): Promise<void> {
    card.querySelector(".media-edit")?.remove();
    const loaded = await api<{ asset: Asset & { tags?: string[] } }>(`/api/assets/${asset.id}`);
    const description = document.createElement("textarea");
    description.rows = 3;
    description.maxLength = 4000;
    description.placeholder = ct("description");
    description.value = loaded.asset.description ?? "";
    const keywords = document.createElement("input");
    keywords.placeholder = ct("keywords");
    keywords.value = (loaded.asset.tags ?? []).join(", ");
    const fields = el("div", "media-edit");
    fields.append(description, keywords);
    fields.append(
        iconAction(ct("save"), ICONS.check, () => {
            void saveDetails(asset.id, description.value, keywords.value).then(() => render());
        }),
    );
    card.append(fields);
}

async function saveDetails(id: string, description: string, keywords: string): Promise<void> {
    const textValue = description.trim();
    if (!textValue) return;
    await api(`/api/assets/${id}`, { method: "PATCH", body: JSON.stringify({ description: textValue }) });
    const names = keywords
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
    await api(`/api/assets/${id}/tags`, { method: "PUT", body: JSON.stringify({ names }) });
}

async function logout(): Promise<void> {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    location.hash = "/login";
}

function statusLabel(status: Asset["status"]): string {
    if (status === "uploading") return ct("uploading");
    if (status === "processing") return ct("processing");
    if (status === "failed") return ct("failed");
    return ct("ready");
}

function parseHash(): CloudRoute {
    const raw = location.hash.replace(/^#/, "");
    if (!raw)
        return {
            path: standalone ? "/dashboard" : "",
            params: new URLSearchParams(),
        };
    const [path, query] = raw.split("?");
    return {
        path: path || "/dashboard",
        params: new URLSearchParams(query ?? ""),
    };
}

const embeddedRoot = document.querySelector<HTMLElement>("#app");
if (embeddedRoot) startCloudApp(embeddedRoot, { standalone: true });

function message(err: unknown): string {
    if (err instanceof ApiError) {
        if (err.code === "invalid_credentials") return ct("invalidCredentials");
        if (err.code === "api_unreachable") return ct("apiUnreachable");
        return err.code;
    }
    return ct("error");
}

function renderMessage(value: string): void {
    const host = must(root);
    host.replaceChildren(el("section", "auth", value));
}

function link(href: string, label: string): HTMLAnchorElement {
    const node = el("a", "text-link", label);
    node.href = href;
    return node;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
    const node = el("button", "button", label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
}

function modalButton(label: string, onClick: () => void, danger = false): HTMLButtonElement {
    const node = el("button", danger ? "dc-btn dc-btn--danger" : "dc-btn dc-btn--secondary", label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
}

function label(caption: string, field: HTMLInputElement): HTMLLabelElement {
    const node = document.createElement("label");
    node.append(text("span", caption), field);
    return node;
}

function workspaceHead(title: string, detail: string): HTMLElement {
    const head = el("div", "workspace-head");
    const copy = el("div", "");
    copy.append(text("h1", title), text("p", detail));
    head.append(copy);
    return head;
}

function text(tag: "h1" | "h2" | "h3" | "p" | "span" | "li" | "strong", value: string): HTMLElement {
    return el(tag, "", value);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, value = ""): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
}

function must<T>(value: T | null): T {
    if (value == null) throw new Error("missing node");
    return value;
}
