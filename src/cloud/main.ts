import "maplibre-gl/dist/maplibre-gl.css";
import { formatMonthYear } from "../ui/date-format.js";
import { formatDayHeading } from "../ui/format.js";
import { createAccountPanel } from "./account-panel.js";
import { ApiError, api } from "./api.js";
import { type Asset, formatDuration, formatRecordedAt, libraryTitle, recordingDate } from "./asset-display.js";
import { libraryRouteTracks, storedCut, visibleDurationSec } from "./visible-cut.js";
import {
    channelLabel,
    cloudLang,
    ct,
    formatBytes,
    formatDashboardDuration,
    formatDistanceKm,
    formatGigabytes,
} from "./copy.js";
import { confirmCloudDelete, confirmDeleteRecording } from "./confirm-delete.js";
import { button, buttonLink, el, ICONS, iconAction, lucide, text } from "./elements.js";
import { closeRouteMap, openRouteMap } from "./route-map.js";
import {
    createStoragePathHelp,
    fetchStoragePath,
    saveStoragePathWithMigrateUi,
    storagePathMessage,
    storagePathPlaceholder,
    storagePathsDiffer,
} from "./storage-path.js";
import { pageEmpty } from "./page-empty.js";
import { appHref, installNavigation, navigate } from "./navigation.js";
import { dashboardPlaceRankings, type PlaceRanking } from "./dashboard-places.js";
import { playlistsPage } from "./playlists-page.js";
import { platesPage } from "./plates-page.js";
import { createPublicPlayer } from "./public-player.js";
import { readRoute } from "./routes.js";
import { createSignInForm } from "./sign-in.js";
import { enqueueUploads } from "./upload-tray.js";
import "./styles.css";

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
    username: string | null;
    displayName: string;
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
    return readRoute();
}

export function startCloudApp(host: HTMLElement, options?: { standalone?: boolean }): void {
    root = host;
    standalone = options?.standalone ?? false;
    if (standalone) {
        document.documentElement.lang = cloudLang();
        document.title = "DashBase";
    }
    // The hosted router in host.ts drives embedded renders.
    if (standalone && !listening) {
        listening = true;
        installNavigation(() => {
            void render();
        });
        void render();
    }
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

/** Renders the current CMS, login or share view and resolves once it is in the DOM. */
export async function renderCloudApp(): Promise<void> {
    let pending = render();
    await pending;
    while (pending !== latestRender) {
        pending = latestRender;
        await pending;
    }
}

let renderToken = 0;
let latestRender: Promise<void> = Promise.resolve();

function render(): Promise<void> {
    latestRender = renderRoute();
    return latestRender;
}

async function renderRoute(): Promise<void> {
    const { path, params } = readRoute();
    if (path === "" || path === "/editor" || path === "/pending") return;
    // The host opens the editor for this path; the grid stays under plain /library.
    if (path === "/library" && (params.get("assets") ?? "").trim()) return;
    const token = ++renderToken;
    if (path.startsWith("/s/")) {
        await renderShare(decodeURIComponent(path.slice(3)));
        return;
    }
    let me: Me | null = null;
    try {
        me = await api<Me>("/api/me");
    } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 401) {
            if (token === renderToken) renderMessage(message(err));
            return;
        }
    }
    if (token !== renderToken) return;
    if (!me) {
        must(root).replaceChildren(createSignInForm(openDashboard));
        return;
    }
    const page = path === "/" ? "/dashboard" : path;
    try {
        const body = await pageBody(page, params);
        if (token === renderToken) shell(body);
    } catch (err) {
        if (token === renderToken) renderMessage(message(err));
    }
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

async function pageBody(page: string, params: URLSearchParams): Promise<HTMLElement> {
    if (page === "/library") return libraryPage();
    if (page === "/playlists") {
        return playlistsPage(params.get("id"), {
            renderCard: (asset, onRemove) => mediaCard(asset, "grid", onRemove),
            refresh: () => void render(),
        });
    }
    if (page === "/plates") {
        return platesPage(params.get("key"), {
            renderCard: (asset) => mediaCard(asset, "grid", undefined, true),
            refresh: () => void render(),
        });
    }
    if (page === "/map") return mapPage();
    return dashboardPage();
}

interface DashboardSummary {
    videos: number;
    bytes: number;
    trips: number;
    favorites: number;
    recent: Asset[];
    uploaded: number;
    pending: number;
    processing: number;
    failed: number;
    durationSec: number;
    averageDurationSec: number | null;
    distanceM: number | null;
    withGps: number;
    playlists: number;
    routePlaces?: PlaceRanking;
    platePlaces?: PlaceRanking;
}

interface StatTile {
    key: string;
    label: string;
    value: string;
    href?: string;
}

async function dashboardPage(): Promise<HTMLElement> {
    const summary = await api<DashboardSummary>("/api/me/summary");
    const notifications = await api<{
        notifications: {
            id: string;
            kind: string;
            payload: { filename?: string };
            createdAt: string;
        }[];
    }>("/api/notifications");
    const page = el("section", "page dashboard-page");
    const head = el("div", "workspace-head");
    const copy = el("div", "");
    copy.append(text("h1", ct("dashboard")));
    head.append(copy);
    page.append(
        head,
        statGrid("primary", [
            { key: "uploaded", label: ct("uploadedVideos"), value: formatDashboardCount(summary.uploaded) },
            {
                key: "average-length",
                label: ct("averageLength"),
                value: formatDashboardDuration(summary.averageDurationSec),
            },
            { key: "storage", label: ct("storageUsed"), value: formatGigabytes(summary.bytes) },
            {
                key: "total-duration",
                label: ct("totalRecordingTime"),
                value: formatDashboardDuration(summary.durationSec),
            },
        ]),
        statGrid("secondary", [
            {
                key: "approved",
                label: ct("approvedVideos"),
                value: formatDashboardCount(summary.videos),
                href: appHref("/library"),
            },
            {
                key: "pending",
                label: ct("pending"),
                value: formatDashboardCount(summary.pending),
                href: appHref("/pending"),
            },
            {
                key: "with-gps",
                label: ct("withGps"),
                value: formatDashboardCount(summary.withGps),
                href: appHref("/map"),
            },
            { key: "distance", label: ct("distanceDriven"), value: formatDistanceKm(summary.distanceM) },
            {
                key: "playlists",
                label: ct("collections"),
                value: formatDashboardCount(summary.playlists),
                href: appHref("/playlists"),
            },
            { key: "processing", label: ct("inProcessing"), value: formatDashboardCount(summary.processing) },
            {
                key: "failed",
                label: ct("failedRecordings"),
                value: formatDashboardCount(summary.failed),
                href: appHref("/pending"),
            },
        ]),
        dashboardPlaceRankings(summary.routePlaces, summary.platePlaces),
        text("h2", ct("recent")),
    );
    if (summary.recent.length > 0) page.append(assetList(summary.recent));
    else page.append(emptyLibrary(buttonLink(appHref("/library"), ct("library"), "primary")));
    if (notifications.notifications.length > 0) {
        page.append(text("h2", ct("activity")));
        const list = el("ul", "activity");
        for (const item of notifications.notifications.slice(0, 8)) {
            const row = el("li", "");
            row.append(text("span", item.payload.filename ?? ""), text("span", activityLabel(item.kind)));
            list.append(row);
        }
        page.append(list);
    }
    return page;
}

function formatDashboardCount(count: number): string {
    return new Intl.NumberFormat(cloudLang() === "de" ? "de-DE" : "en-GB").format(count);
}

function statGrid(kind: "primary" | "secondary", tiles: StatTile[]): HTMLElement {
    const grid = el("div", `stat-grid stat-grid--${kind}`);
    for (const tile of tiles) grid.append(statTile(tile));
    return grid;
}

function statTile(tile: StatTile): HTMLElement {
    const node = tile.href ? el("a", "stat-tile stat-tile--link") : el("div", "stat-tile");
    node.dataset.stat = tile.key;
    if (tile.href && node instanceof HTMLAnchorElement) node.href = tile.href;
    node.append(el("span", "stat-label", tile.label), statValue(tile.value));
    return node;
}

/** Splits a trailing unit so GB and km can sit beside the figure in the muted color. */
function statValue(formatted: string): HTMLElement {
    const value = el("span", "stat-value");
    const match = /^(.*) (GB|km)$/.exec(formatted);
    if (!match) {
        value.textContent = formatted;
        return value;
    }
    value.append(document.createTextNode(match[1] ?? ""), el("span", "stat-unit", ` ${match[2]}`));
    return value;
}

function emptyLibrary(action: HTMLElement): HTMLElement {
    return pageEmpty({ title: ct("emptyLibraryTitle"), hint: ct("emptyLibraryHint"), action });
}

function activityLabel(kind: string): string {
    return kind === "asset.failed" ? ct("failed") : ct("ready");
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
    if (data.assets.length > 0) page.append(groupedAssetList(data.assets, view));
    else if (search.value.trim())
        page.append(pageEmpty({ title: ct("emptySearchTitle"), hint: ct("emptySearchHint") }));
    else page.append(emptyLibrary(buttonLink(appHref("/pending"), ct("pending"))));
    if (data.assets.some((asset) => asset.status === "processing")) scheduleLibraryRefresh();
    return page;
}

let libraryRefreshTimer = 0;

/** Approved clips render on the worker; poll until they turn ready. */
function scheduleLibraryRefresh(): void {
    window.clearTimeout(libraryRefreshTimer);
    libraryRefreshTimer = window.setTimeout(() => {
        const { path, params } = readRoute();
        if (path === "/library" && !(params.get("assets") ?? "").trim()) void render();
    }, 5000);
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

/** With `onRemove` the last action takes the card out of its list instead of deleting the recording. */
function mediaCard(
    asset: Asset,
    view: "grid" | "list",
    onRemove?: (opener: HTMLElement) => void,
    viewOnly = false,
): HTMLElement {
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
    const shownDuration = visibleDurationSec(asset);
    if (shownDuration != null && shownDuration > 0) {
        const duration = chip(formatDuration(shownDuration));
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
                navigate(`/library?assets=${encodeURIComponent(asset.id)}`);
            }),
            iconAction(ct("download"), ICONS.download, () => {
                navigate(`/library?assets=${encodeURIComponent(asset.id)}&download=1`);
            }),
        );
        if (!viewOnly) {
            actions.append(
                iconAction(ct("editDetails"), ICONS.pencil, () => {
                    void editDetails(card, asset);
                }),
            );
        }
    }
    if (!viewOnly) {
        actions.append(
            onRemove
                ? iconAction(ct("removeFromPlaylist"), ICONS.close, onRemove)
                : iconAction(ct("remove"), ICONS.trash, (opener) => {
                      void confirmDeleteRecording(asset, opener).then((isConfirmed) => {
                          if (!isConfirmed) return;
                          card.remove();
                          void api(`/api/assets/${asset.id}`, { method: "DELETE" }).then(
                              () => render(),
                              () => render(),
                          );
                      });
                  }),
        );
    }
    if (actions.childElementCount > 0) thumb.append(actions);

    if (asset.status === "ready") {
        thumb.tabIndex = 0;
        thumb.setAttribute("role", "button");
        thumb.setAttribute("aria-label", `${ct("openEditor")}: ${title}`);
        const open = (): void => {
            navigate(`/library?assets=${encodeURIComponent(asset.id)}`);
        };
        thumb.addEventListener("click", (event) => {
            if ((event.target as HTMLElement | null)?.closest(".media-actions")) return;
            open();
        });
        thumb.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            // Keys on an action button belong to that button.
            if (event.target !== thumb) return;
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
            if (err instanceof ApiError && err.status === 401) host.append(settingsLoginLink());
            else host.append(text("p", message(err)));
        });
    host.append(
        button(
            ct("storagePathSave"),
            () => {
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
            },
            "primary",
        ),
    );
}

function fillAccountSettings(host: HTMLElement): void {
    const token = ++accountToken;
    void api<Me>("/api/me")
        .then((me) => {
            if (token !== accountToken) return;
            host.replaceChildren();
            host.append(createAccountPanel(me, () => fillAccountSettings(host)));
            host.append(text("p", `${ct("storageUsed")}: ${formatBytes(me.storageUsedBytes)}`));
            host.append(button(ct("logout"), () => void logout()));
            const sessions = el("div", "account-sessions");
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
                            button(ct("revoke"), (opener) => {
                                void confirmCloudDelete({
                                    title: ct("revokeSessionTitle"),
                                    subject: session.userAgent || session.id,
                                    body: ct("revokeSessionBody"),
                                    confirmLabel: ct("revoke"),
                                    opener,
                                }).then((isConfirmed) => {
                                    if (!isConfirmed) return;
                                    void api(`/api/me/sessions/${session.id}`, { method: "DELETE" }).then(() =>
                                        fillAccountSettings(host),
                                    );
                                });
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
            if (err instanceof ApiError && err.status === 401) host.append(settingsLoginLink());
            else host.append(text("p", message(err)));
        });
}

function openDashboard(): void {
    navigate("/dashboard");
}

/** Failure line of the share form, hidden until there is one. */
function authNote(): HTMLElement {
    const note = el("p", "auth-note");
    note.setAttribute("role", "alert");
    note.hidden = true;
    return note;
}

function shareUnlockForm(token: string): HTMLElement {
    const form = document.createElement("form");
    form.className = "auth-form";
    const password = document.createElement("input");
    password.type = "password";
    password.required = true;
    password.autocomplete = "off";
    const note = authNote();
    note.id = "dashbase-share-note";
    const submit = el("button", "dc-btn dc-btn--primary", ct("unlock"));
    submit.type = "submit";
    form.append(label(ct("password"), password), note, submit);
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        submit.disabled = true;
        note.hidden = true;
        password.removeAttribute("aria-invalid");
        password.removeAttribute("aria-describedby");
        void api(`/api/public/shares/${encodeURIComponent(token)}/unlock`, {
            method: "POST",
            body: JSON.stringify({ password: password.value }),
        })
            .then(() => render())
            .catch((err: unknown) => {
                note.textContent = shareError(err);
                note.hidden = false;
                password.setAttribute("aria-describedby", note.id);
                if (err instanceof ApiError && err.code === "invalid_credentials") {
                    password.setAttribute("aria-invalid", "true");
                }
                password.focus();
                password.select();
            })
            .finally(() => {
                submit.disabled = false;
            });
    });
    return form;
}

function shareError(err: unknown): string {
    if (err instanceof ApiError) {
        if (err.code === "invalid_credentials") return ct("sharePasswordWrong");
        if (err.code === "api_unreachable") return ct("apiUnreachable");
        if (err.status === 404) return ct("publicNotFound");
    }
    return ct("error");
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
                    durationSec?: number | null;
                    trimStartSec?: number | null;
                    trimEndSec?: number | null;
                }[];
            };
        }>(`/api/public/shares/${encodeURIComponent(token)}`);
        if (data.passwordRequired) {
            page.append(shareUnlockForm(token));
        } else {
            page.append(text("p", ct("downloadNotProtection")));
            for (const asset of data.share?.assets ?? []) {
                if (asset.contentType.startsWith("video/")) {
                    page.append(
                        el("h2", "shared-name", asset.filename),
                        createPublicPlayer({
                            src: `/api/public/shares/${encodeURIComponent(token)}/assets/${asset.id}`,
                            durationSec: asset.durationSec,
                            trimStartSec: asset.trimStartSec,
                            trimEndSec: asset.trimEndSec,
                            platesUrl: `/api/public/shares/${encodeURIComponent(token)}/assets/${asset.id}/plates`,
                        }),
                    );
                } else {
                    page.append(text("p", asset.filename));
                }
                if (data.share?.allowDownload) {
                    page.append(
                        buttonLink(
                            `/api/public/shares/${encodeURIComponent(token)}/assets/${asset.id}?download=1`,
                            ct("download"),
                        ),
                    );
                }
            }
        }
    } catch (err) {
        page.append(text("p", shareError(err)));
    }
    host.append(page);
}

async function mapPage(): Promise<HTMLElement> {
    const page = el("section", "page map-page");
    const [data, library] = await Promise.all([
        api<{ tracks: { assetId: string; filename: string; points: { lat: number; lon: number; t?: number }[] }[] }>(
            "/api/tracks",
        ),
        api<{ assets: Asset[] }>("/api/assets?surface=library"),
    ]);
    const assetsById = new Map(library.assets.map((asset) => [asset.id, asset]));
    const tracks = libraryRouteTracks(data.tracks, library.assets)
        .filter((track) => track.points.length > 1)
        .map((track) => {
            const asset = assetsById.get(track.assetId);
            const cut = asset ? storedCut(asset.durationSec, asset.overlay) : null;
            return {
                assetId: track.assetId,
                points: track.points,
                cutStartSec: cut?.startSec ?? 0,
                hasPoster: asset?.hasPoster ?? false,
                channel: asset?.channel ?? null,
            };
        });
    if (tracks.length === 0) {
        // Full-bleed map pages drop main padding; the empty state keeps the
        // same inset and title as Übersicht and Mediathek.
        const empty = el("section", "page");
        empty.append(
            text("h1", ct("map")),
            pageEmpty({
                title: ct("emptyMapTitle"),
                hint: ct("emptyMapHint"),
                action: buttonLink(appHref("/library"), ct("library"), "primary"),
            }),
        );
        return empty;
    }
    const host = el("div", "route-map");
    page.append(host);
    window.setTimeout(() => {
        if (!host.isConnected) return;
        openRouteMap(host, tracks);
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
    closeSettingsModal();
    navigate("/login");
}

function settingsLoginLink(): HTMLAnchorElement {
    const node = link(appHref("/login"), ct("login"));
    node.addEventListener("click", closeSettingsModal);
    return node;
}

function closeSettingsModal(): void {
    const modal = document.getElementById("settings-modal");
    if (modal && !modal.hidden) document.getElementById("settings-modal-close")?.click();
}

function statusLabel(status: Asset["status"]): string {
    if (status === "uploading") return ct("uploading");
    if (status === "processing") return ct("processing");
    if (status === "failed") return ct("failed");
    return ct("ready");
}

const embeddedRoot = document.querySelector<HTMLElement>("#app");
if (embeddedRoot) startCloudApp(embeddedRoot, { standalone: true });

function message(err: unknown): string {
    if (err instanceof ApiError) {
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

function label(caption: string, field: HTMLInputElement): HTMLLabelElement {
    const node = document.createElement("label");
    node.append(text("span", caption), field);
    return node;
}

function must<T>(value: T | null): T {
    if (value == null) throw new Error("missing node");
    return value;
}
