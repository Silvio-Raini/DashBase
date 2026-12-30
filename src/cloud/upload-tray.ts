import { createLogger } from "../log.js";
import { channelLabel, ct, ctName, formatBytes } from "./copy.js";
import { el, lucide, setText } from "./elements.js";
import { navigate } from "./navigation.js";
import {
    fetchProcessing,
    hasFailedStep,
    hasStarted,
    isBusy,
    isRequested,
    PROCESSING_SETTLED_EVENT,
    PROCESSING_STARTED_EVENT,
    type ProcessingAsset,
    processingProgress,
    updateProcessingSteps,
} from "./processing-steps.js";
import { ensureStoragePathForUpload, storagePathMessage } from "./storage-path.js";
import { ApiError } from "./api.js";
import { announceQueuedFiles, uploadFile } from "./upload.js";
import { loadUploadLimit, runUploadQueue, type UploadQueue } from "./upload-queue.js";
import { loadRememberedTray, type RememberedRecording, saveRememberedTray } from "./upload-tray-memory.js";

/** `processing` and `unprocessed` follow a finished upload on the server. */
type ItemStatus = "queued" | "uploading" | "processing" | "done" | "duplicate" | "failed" | "unprocessed";

interface UploadItem {
    id: string;
    /** Null for a recording restored from the server after a reload. */
    file: File | null;
    name: string;
    size: number;
    kind: "original" | "sidecar";
    status: ItemStatus;
    ratio: number;
    error: string | null;
    /** File-level retries after a transient network failure. */
    attempts: number;
    assetId: string | null;
    processing: ProcessingAsset | null;
    /** Whether the user opened or closed the steps of a finished recording. */
    isExpanded: boolean | null;
}

interface RowView {
    node: HTMLElement;
    meta: HTMLElement;
    fill: HTMLElement;
    size: HTMLElement;
    line: HTMLElement;
    stepsToggle: HTMLButtonElement | null;
    steps: HTMLElement | null;
    note: HTMLElement | null;
    retry: HTMLButtonElement | null;
}

interface TrayView {
    root: HTMLElement;
    title: HTMLElement;
    local: HTMLElement;
    toggle: HTMLButtonElement;
    dismiss: HTMLButtonElement;
    body: HTMLElement;
    hint: HTMLElement;
    rows: Map<UploadItem, RowView>;
    foot: HTMLElement;
    openPending: HTMLButtonElement;
}

const FILE_ATTEMPTS = 5;
const POLL_MS = 2500;
/** Well inside the server's lease on an announced queue. */
const ANNOUNCE_MS = 60_000;
/** Up to this many recordings show their steps even before they start. */
const ALWAYS_EXPANDED = 3;
/** Spare rows to hold still in case the first one in view leaves or moves. */
const ANCHOR_ROWS = 3;
const DISMISSED_KEY = "dashbase-processing-dismissed";
const CHEVRON_DOWN = ["m6 9 6 6 6-6"];

const log = createLogger("upload-tray");

let items: UploadItem[] = [];
let batchId: string | null = null;
let pumping = false;
let queue: UploadQueue | null = null;
let isLocalConnection = false;
let collapsed = false;
let tray: TrayView | null = null;
let paintFrame = 0;
const progressed = new Set<UploadItem>();
let unloadArmed = false;
let pollTimer = 0;
let isPolling = false;
let pollAgain = false;
let isWatching = false;
let isListening = false;
let hasPollFailed = false;
let dismissed: Set<string> | null = null;
/** Remembered recordings the server has not answered for yet. */
let unrestored: RememberedRecording[] = [];

/** True while at least one file is waiting or uploading. */
export function hasActiveUploads(): boolean {
    return items.some(isUploading);
}

function isUploading(item: UploadItem): boolean {
    return item.status === "queued" || item.status === "uploading";
}

/**
 * Re-attaches the tray to document.body after a product page switch. Hash
 * routes must not tear uploads down; this only restores stacking if something
 * moved or detached the node.
 */
export function pinUploadTray(): void {
    if (!tray || items.length === 0) return;
    raiseTray(tray);
    tray.root.hidden = false;
}

/** Shows recordings the server is still processing, also after a reload. */
export function watchProcessing(isSignedIn: boolean): void {
    if (!isListening) {
        isListening = true;
        window.addEventListener(PROCESSING_STARTED_EVENT, (event) => {
            const id = (event as CustomEvent<unknown>).detail;
            if (typeof id !== "string") return;
            dismissedIds().delete(id);
            saveDismissed();
            const listed = items.find((item) => item.assetId === id && item.status !== "processing");
            if (listed) {
                listed.status = "processing";
                listed.processing = null;
                listed.ratio = 0;
                listed.isExpanded = null;
            }
            collapsed = false;
            isWatching = true;
            void poll();
        });
    }
    if (isSignedIn === isWatching) return;
    isWatching = isSignedIn;
    if (isSignedIn) {
        const remembered = loadRememberedTray();
        unrestored = remembered.recordings;
        if (unrestored.length > 0 && items.length === 0) collapsed = remembered.isCollapsed;
        void poll();
        return;
    }
    window.clearTimeout(pollTimer);
    // The remembered recordings stay stored for the next sign-in in this tab.
    items = items.filter((item) => item.status !== "processing" && item.file != null && !item.processing);
    unrestored = [];
    if (tray) paintNow();
}

/** A finished recording whose steps can be opened again. */
function hasFinishedSteps(item: UploadItem): boolean {
    return (item.status === "done" || item.status === "unprocessed") && (item.processing?.steps.length ?? 0) > 0;
}

function rememberTray(): void {
    if (!isWatching) return;
    const listed = items.flatMap((item): RememberedRecording[] => {
        if (!item.assetId || (item.status !== "processing" && !hasFinishedSteps(item))) return [];
        return [{ id: item.assetId, isFinished: item.status !== "processing", isExpanded: item.isExpanded }];
    });
    const known = new Set(listed.map(({ id }) => id));
    saveRememberedTray({
        isCollapsed: collapsed,
        recordings: [...unrestored.filter(({ id }) => !known.has(id)), ...listed],
    });
}

/** Queues files into the bottom-right tray without leaving the current page. */
export function enqueueUploads(files: readonly File[]): void {
    const next = files.filter((file) => file.size > 0);
    if (next.length === 0) return;
    void (async () => {
        if (!(await ensureStoragePathForUpload())) return;
        batchId ??= crypto.randomUUID();
        for (const file of next) {
            items.push({
                id: crypto.randomUUID(),
                file,
                name: file.name,
                size: file.size,
                kind: isSidecar(file.name) ? "sidecar" : "original",
                status: "queued",
                ratio: 0,
                error: null,
                attempts: 0,
                assetId: null,
                processing: null,
                isExpanded: null,
            });
        }
        collapsed = false;
        armUnloadGuard();
        paintNow();
        void pump();
    })();
}

function isSidecar(filename: string): boolean {
    return /\.(gpx|nmea|txt|csv|kml|srt|log)$/i.test(filename);
}

function isRetryableUploadError(err: unknown): boolean {
    if (err instanceof ApiError) {
        return err.code === "api_unreachable" || err.status >= 500;
    }
    return err instanceof Error && err.message.startsWith("part upload failed");
}

/** Files the server should still expect. It does not count uploads in flight by itself. */
function expectedNames(except?: UploadItem): string[] {
    return items.filter((row) => row !== except && isUploading(row)).map((row) => row.name);
}

async function announce(id: string, names: readonly string[]): Promise<void> {
    try {
        await announceQueuedFiles(id, names);
    } catch (err) {
        // Without it the server stops waiting when the lease runs out.
        log.warn("upload queue announcement failed", { code: err instanceof ApiError ? err.code : "unknown" });
    }
}

async function pump(): Promise<void> {
    if (pumping) {
        queue?.fill();
        return;
    }
    pumping = true;
    batchId ??= crypto.randomUUID();
    const batch = batchId;
    let announced = false;
    let heartbeat: Promise<void> = Promise.resolve();
    const refresh = (): void => {
        if (!announced) return;
        heartbeat = heartbeat.then(() => {
            const names = expectedNames();
            return names.length > 0 ? announce(batch, names) : undefined;
        });
    };
    const timer = window.setInterval(refresh, ANNOUNCE_MS);
    try {
        const { limit, isLocal } = await loadUploadLimit();
        isLocalConnection = isLocal;
        // Files added just as the queue drained start another round.
        while (items.some((row) => row.status === "queued")) {
            queue = runUploadQueue(
                {
                    waiting: () => items.filter((row) => row.status === "queued" && row.file != null),
                    run: async (item) => {
                        let sent: ReadonlySet<string> = new Set();
                        await uploadItem(item, batch, () => {
                            const names = expectedNames(item);
                            if (names.length > 0) announced = true;
                            sent = new Set(names);
                            return names;
                        });
                        // Completions overlap, so the server may hold an outdated list.
                        if (item.status === "failed" || item.status === "duplicate") refresh();
                        else if (expectedNames().some((name) => !sent.has(name))) {
                            announced = true;
                            refresh();
                        }
                    },
                },
                limit,
            );
            await queue.drained;
            queue = null;
        }
    } finally {
        window.clearInterval(timer);
        queue = null;
        isLocalConnection = false;
        pumping = false;
        batchId = items.some(isUploading) ? batchId : null;
        paintNow();
        if (announced) void heartbeat.then(() => announce(batch, []));
    }
}

async function uploadItem(item: UploadItem, batch: string, queuedFiles: () => readonly string[]): Promise<void> {
    if (!item.file) return;
    while (true) {
        item.status = "uploading";
        item.ratio = 0;
        paintNow();
        try {
            item.assetId = await uploadFile(
                item.file,
                item.kind,
                (ratio) => {
                    item.ratio = ratio;
                    schedulePaint(item);
                },
                batch,
                queuedFiles,
            );
            item.ratio = 1;
            item.error = null;
            if (item.kind === "original") {
                item.status = "processing";
                isWatching = true;
                void poll();
            } else {
                item.status = "done";
            }
        } catch (err) {
            if (err instanceof ApiError && err.code === "duplicate_asset") {
                item.status = "duplicate";
                item.ratio = 1;
                item.error = ct("uploadDuplicate");
            } else if (isRetryableUploadError(err) && item.attempts + 1 < FILE_ATTEMPTS) {
                item.attempts += 1;
                item.status = "queued";
                item.error = null;
                paintNow();
                await sleep(400 * 2 ** (item.attempts - 1));
                continue;
            } else {
                item.status = "failed";
                item.error =
                    err instanceof ApiError && err.code.startsWith("storage_path")
                        ? storagePathMessage(err)
                        : err instanceof ApiError && err.code === "api_unreachable"
                          ? ct("apiUnreachable")
                          : err instanceof Error && err.message.startsWith("part upload failed")
                            ? ct("partUploadFailed")
                            : err instanceof Error
                              ? err.message
                              : ct("error");
            }
        }
        paintNow();
        return;
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function dismissedIds(): Set<string> {
    if (dismissed) return dismissed;
    dismissed = new Set();
    try {
        const stored: unknown = JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]");
        if (Array.isArray(stored)) for (const id of stored) if (typeof id === "string") dismissed.add(id);
    } catch {
        // Blocked storage only means a closed tray comes back after a reload.
    }
    return dismissed;
}

function saveDismissed(): void {
    try {
        sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissedIds()]));
    } catch {
        // See dismissedIds.
    }
}

async function poll(): Promise<void> {
    if (!isWatching) return;
    if (isPolling) {
        pollAgain = true;
        return;
    }
    isPolling = true;
    window.clearTimeout(pollTimer);
    const hidden = [...dismissedIds()];
    const ids = [
        ...new Set([
            ...items.flatMap((item) => (item.status === "processing" && item.assetId ? [item.assetId] : [])),
            ...unrestored.map(({ id }) => id),
            ...hidden,
        ]),
    ];
    let hasSettled = false;
    try {
        const assets = await fetchProcessing(ids);
        hasPollFailed = false;
        if (isWatching) hasSettled = applyProcessing(assets, ids);
    } catch (err) {
        if (err instanceof ApiError && err.status === 401) watchProcessing(false);
        else if (!hasPollFailed) {
            hasPollFailed = true;
            log.warn("processing state unavailable", { code: err instanceof ApiError ? err.code : "unknown" });
        }
    } finally {
        isPolling = false;
    }
    if (!isWatching) return;
    if (hasSettled) window.dispatchEvent(new Event(PROCESSING_SETTLED_EVENT));
    if (pollAgain) {
        pollAgain = false;
        void poll();
        return;
    }
    if (dismissedIds().size > 0 || items.some((item) => item.status === "processing")) {
        pollTimer = window.setTimeout(() => void poll(), POLL_MS);
    }
}

function applyStatus(item: UploadItem, asset: ProcessingAsset): void {
    item.processing = asset;
    item.ratio = processingProgress(asset);
    if (asset.status === "processing" || asset.status === "uploading") item.status = "processing";
    else item.status = asset.status === "failed" ? "unprocessed" : "done";
}

/** Merges the server's view into the tray. True when a recording left processing. */
function applyProcessing(assets: ProcessingAsset[], requested: readonly string[]): boolean {
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const before = JSON.stringify(items.map((item) => [item.id, item.status, item.processing]));
    const isAnswered = (id: string): boolean => {
        const index = requested.indexOf(id);
        return index >= 0 && isRequested(index);
    };
    let hasSettled = false;
    const kept: UploadItem[] = [];
    for (const item of items) {
        if (item.status !== "processing" || !item.assetId) {
            kept.push(item);
            continue;
        }
        const asset = byId.get(item.assetId);
        if (asset) {
            applyStatus(item, asset);
            if (item.status !== "processing") hasSettled = true;
        } else if (isAnswered(item.assetId)) {
            // Removed on the server, for example as a duplicate.
            hasSettled = true;
            if (!item.file) continue;
            item.status = "done";
            item.processing = null;
            item.ratio = 1;
        }
        kept.push(item);
    }
    const known = new Set(kept.map((item) => item.assetId));
    const restore = (asset: ProcessingAsset, isExpanded: boolean | null): void => {
        const item: UploadItem = {
            id: asset.id,
            file: null,
            name: asset.filename,
            size: asset.byteSize,
            kind: "original",
            status: "processing",
            ratio: 0,
            error: null,
            attempts: 0,
            assetId: asset.id,
            processing: null,
            isExpanded,
        };
        applyStatus(item, asset);
        kept.push(item);
        known.add(asset.id);
    };
    for (const { id, isFinished, isExpanded } of unrestored) {
        const asset = byId.get(id);
        if (!asset || known.has(id) || dismissedIds().has(id)) continue;
        if (asset.status !== "processing") {
            if (!isFinished) hasSettled = true;
            if (asset.steps.length === 0) continue;
        }
        restore(asset, asset.status === "processing" ? null : isExpanded);
    }
    unrestored = [];
    for (const asset of assets) {
        if (asset.status !== "processing" || known.has(asset.id) || dismissedIds().has(asset.id)) continue;
        restore(asset, null);
    }
    let isDismissedChanged = false;
    for (const id of dismissedIds()) {
        const asset = byId.get(id);
        if (asset ? asset.status === "processing" : !isAnswered(id)) continue;
        dismissedIds().delete(id);
        isDismissedChanged = true;
        hasSettled = true;
    }
    if (isDismissedChanged) saveDismissed();
    items = kept;
    // On the review page the finished list would only cover the player.
    const isAllDone = items.every((item) => item.status !== "processing" && !isUploading(item) && !hasErrors(item));
    if (hasSettled && isAllDone && document.body.classList.contains("dashbase-pending")) collapsed = true;
    const after = JSON.stringify(items.map((item) => [item.id, item.status, item.processing]));
    // An unchanged answer needs no repaint.
    if (before !== after) paintNow();
    else rememberTray();
    return hasSettled;
}

function armUnloadGuard(): void {
    if (unloadArmed) return;
    unloadArmed = true;
    // Full reloads (locale switch, tab close) abort in-flight XHR. Hash routes
    // inside DashBase do not fire this; they must keep the queue running.
    window.addEventListener("beforeunload", (ev) => {
        if (!hasActiveUploads()) return;
        ev.preventDefault();
        ev.returnValue = "";
    });
}

function schedulePaint(item: UploadItem): void {
    progressed.add(item);
    if (paintFrame) return;
    paintFrame = requestAnimationFrame(() => {
        paintFrame = 0;
        const changed = [...progressed];
        progressed.clear();
        for (const row of changed) {
            const view = tray?.rows.get(row);
            if (!view) {
                paintNow();
                return;
            }
            paintProgress(view, row);
        }
    });
}

/** Keeps the tray last among body children so it stacks above other fixed layers. */
function raiseTray(view: TrayView): void {
    if (document.body.lastElementChild === view.root) return;
    // Moving a node drops its scroll position and restarts its animations.
    const { scrollTop } = view.body;
    document.body.append(view.root);
    if (scrollTop > 0) view.body.scrollTop = scrollTop;
}

function trayButton(className: string, focus: string, onClick: () => void): HTMLButtonElement {
    const node = el("button", className);
    node.type = "button";
    node.dataset.focus = focus;
    node.addEventListener("click", onClick);
    return node;
}

/**
 * Builds the tray once. Later paints change it in place: a replaced list
 * would cut off a running swipe, drag or key scroll and restart the spinners.
 */
function ensureTray(): TrayView {
    if (tray) {
        raiseTray(tray);
        return tray;
    }
    const root = el("aside", "dashbase-upload-tray");
    root.id = "dashbase-upload-tray";
    root.hidden = true;
    const head = el("div", "dashbase-upload-tray-head");
    const title = el("strong", "");
    const toggle = trayButton("dashbase-upload-tray-icon", "toggle", () => {
        collapsed = !collapsed;
        paintNow();
    });
    const dismiss = trayButton("dashbase-upload-tray-icon", "dismiss", () => {
        if (hasActiveUploads()) return;
        // Processing goes on unseen; the poll still reports when it ends.
        for (const item of items) {
            if (item.status === "processing" && item.assetId) dismissedIds().add(item.assetId);
        }
        for (const { id, isFinished } of unrestored) if (!isFinished) dismissedIds().add(id);
        saveDismissed();
        unrestored = [];
        items = [];
        batchId = null;
        paintNow();
    });
    dismiss.textContent = "×";
    const local = el("span", "dashbase-upload-tray-local");
    head.append(title, local, toggle, dismiss);
    const body = el("div", "dashbase-upload-tray-body");
    const foot = el("div", "dashbase-upload-tray-foot");
    const openPending = trayButton("dc-btn dc-btn--primary", "pending", () => {
        items = items.filter((row) => row.status === "failed" || row.status === "processing" || hasFinishedSteps(row));
        // Finished recordings stay within reach without covering the player.
        if (items.some(hasFinishedSteps)) collapsed = true;
        paintNow();
        navigate("/pending");
    });
    root.append(head, body, foot);
    document.body.append(root);
    tray = {
        root,
        title,
        local,
        toggle,
        dismiss,
        body,
        hint: el("p", "dashbase-processing-hint"),
        rows: new Map(),
        foot,
        openPending,
    };
    return tray;
}

function hasErrors(item: UploadItem): boolean {
    return (
        item.status === "failed" ||
        item.status === "unprocessed" ||
        (item.status === "done" && item.processing != null && hasFailedStep(item.processing))
    );
}

/** Keeps the cameras of one capture next to each other. */
function orderedItems(): UploadItem[] {
    const groups = new Map<string, UploadItem[]>();
    for (const item of items) {
        const key = item.processing?.group ?? `item:${item.id}`;
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return [...groups.values()].flat();
}

function trayTitle(active: number, processing: number): string {
    if (active > 0) {
        // Several files run at once, so the count names the finished ones.
        return ct("uploadTrayProgress")
            .replace("{done}", String(items.length - active))
            .replace("{total}", String(items.length));
    }
    if (processing > 0) return ctName("processingTrayActive", String(processing));
    if (items.some((row) => (row.processing?.steps.length ?? 0) > 0)) {
        return ct(items.some(hasErrors) ? "processingTrayFinishedWithErrors" : "processingTrayFinished");
    }
    return ct(items.some((row) => row.status === "failed") ? "uploadTrayFinishedWithErrors" : "uploadTrayFinished");
}

interface ScrollAnchor {
    node: Element;
    offset: number;
}

/** The first rows that start in view, with their distance from the list's top edge. */
function scrollAnchors(body: HTMLElement): ScrollAnchor[] {
    if (body.hidden || body.scrollTop <= 0) return [];
    const top = body.getBoundingClientRect().top;
    const anchors: ScrollAnchor[] = [];
    for (const node of body.querySelectorAll(".dashbase-upload-tray-row")) {
        const offset = node.getBoundingClientRect().top - top;
        if (offset < 0) continue;
        anchors.push({ node, offset });
        if (anchors.length === ANCHOR_ROWS) break;
    }
    return anchors;
}

/**
 * Holds the rows in view still when rows above them open or close their
 * steps. Done by hand because Safari before 27 has no scroll anchoring.
 */
function restoreScroll(body: HTMLElement, anchors: readonly ScrollAnchor[], moved: ReadonlySet<Element>): void {
    const anchor = anchors.find(({ node }) => node.parentElement === body && !moved.has(node));
    if (!anchor) return;
    const shift = anchor.node.getBoundingClientRect().top - body.getBoundingClientRect().top - anchor.offset;
    // Writing scrollTop without need would interrupt a smooth scroll.
    if (Math.abs(shift) >= 1) body.scrollTop += shift;
}

function paintNow(): void {
    const { root, title, local, toggle, dismiss, body, hint, rows, foot, openPending } = ensureTray();
    rememberTray();
    if (items.length === 0) {
        root.hidden = true;
        body.replaceChildren();
        rows.clear();
        return;
    }
    const anchors = collapsed ? [] : scrollAnchors(body);
    root.hidden = false;
    root.classList.toggle("is-collapsed", collapsed);

    const active = items.filter(isUploading).length;
    const processing = items.filter((row) => row.status === "processing").length;
    setText(title, trayTitle(active, processing));
    local.hidden = !isLocalConnection || active === 0;
    if (!local.hidden) {
        setText(local, ct("uploadTrayLocal"));
        local.title = ct("uploadTrayLocalHint");
    }
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", collapsed ? ct("uploadTrayExpand") : ct("uploadTrayCollapse"));
    setText(toggle, collapsed ? "▴" : "▾");
    dismiss.setAttribute("aria-label", ct("close"));
    dismiss.disabled = active > 0;
    body.hidden = collapsed;

    const groupSizes = new Map<string, number>();
    for (const item of items) {
        if (item.processing) groupSizes.set(item.processing.group, (groupSizes.get(item.processing.group) ?? 0) + 1);
    }
    const ordered = orderedItems();
    const held = ordered.flatMap((item) => (item.status === "processing" && item.processing ? [item.processing] : []));
    // A long queue lists the steps of the recordings being worked on.
    const expanded = new Set(
        held.filter((asset) => held.length <= ALWAYS_EXPANDED || isBusy(asset) || hasFailedStep(asset)),
    );
    const next = held.find((asset) => processingProgress(asset) < 1) ?? held[0];
    if (next && !held.some(isBusy)) expanded.add(next);

    const kept = new Set(ordered);
    for (const [item, view] of rows) {
        if (kept.has(item)) continue;
        view.node.remove();
        rows.delete(item);
    }
    const children: Element[] = [];
    if (processing > 0) {
        setText(hint, ct("processingTrayHint"));
        children.push(hint);
    } else hint.remove();
    for (const item of ordered) {
        let view = rows.get(item);
        if (!view) {
            view = createRow(item);
            rows.set(item, view);
        }
        const isGrouped = item.processing != null && (groupSizes.get(item.processing.group) ?? 0) > 1;
        paintRow(view, item, isGrouped, item.processing != null && expanded.has(item.processing));
        children.push(view.node);
    }
    const moved = new Set<Element>();
    children.forEach((child, index) => {
        const current = body.children[index] ?? null;
        if (current === child) return;
        if (child.parentElement === body) moved.add(child);
        body.insertBefore(child, current);
    });

    const canOpenPending =
        processing === 0 ||
        items.some((item) => item.kind === "original" && (item.status === "done" || item.status === "unprocessed"));
    foot.hidden = collapsed || active > 0 || !canOpenPending;
    if (foot.hidden) openPending.remove();
    else {
        setText(openPending, ct("pending"));
        if (!openPending.parentElement) foot.append(openPending);
    }
    restoreScroll(body, anchors, moved);
}

function metaLabel(item: UploadItem): string {
    switch (item.status) {
        case "queued":
            return ct("uploadTrayQueued");
        case "uploading":
            return `${Math.round(item.ratio * 100)}%`;
        case "processing":
            return item.processing && !hasStarted(item.processing) ? ct("processingStateWaiting") : ct("processing");
        case "done":
            return ct("ready");
        case "duplicate":
            return item.error ?? ct("uploadDuplicate");
        case "unprocessed":
            return ct("failed");
        default:
            return item.error ?? ct("failed");
    }
}

function createRow(item: UploadItem): RowView {
    const node = el("div", "dashbase-upload-tray-row");
    const name = el("span", "dashbase-upload-tray-name", item.name);
    name.title = item.name;
    const meta = el("span", "dashbase-upload-tray-meta");
    const bar = el("div", "dashbase-upload-tray-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("i", "");
    bar.append(fill);
    const size = el("small", "");
    const line = el("div", "dashbase-upload-tray-line");
    line.append(size);
    node.append(name, meta, bar, line);
    return { node, meta, fill, size, line, stepsToggle: null, steps: null, note: null, retry: null };
}

function paintProgress(view: RowView, item: UploadItem): void {
    setText(view.meta, metaLabel(item));
    const isFull = item.status === "done" || item.status === "unprocessed";
    view.fill.style.width = `${Math.round((isFull ? 1 : item.ratio) * 100)}%`;
}

function paintRow(view: RowView, item: UploadItem, isGrouped: boolean, isExpanded: boolean): void {
    const { node } = view;
    node.dataset.status = item.status;
    paintProgress(view, item);
    const camera = isGrouped ? channelLabel(item.processing?.channel) : null;
    setText(view.size, camera ? `${camera} · ${formatBytes(item.size)}` : formatBytes(item.size));

    const isFoldable = hasFinishedSteps(item);
    const isOpen = isFoldable ? areStepsOpen(item) : isExpanded;
    paintStepsToggle(view, item, isFoldable, isOpen);
    const details = item.processing ? processingDetails(item.processing, isOpen) : null;
    if (item.processing && details) {
        if (!view.steps) {
            view.steps = el("ul", "dashbase-processing-steps");
            node.append(view.steps);
        }
        updateProcessingSteps(view.steps, item.processing);
    } else {
        view.steps?.remove();
        view.steps = null;
    }
    if (details?.note) {
        if (!view.note) {
            view.note = el("p", "dashbase-processing-note");
            node.append(view.note);
        }
        setText(view.note, details.note);
    } else {
        view.note?.remove();
        view.note = null;
    }

    if (item.status === "failed") {
        if (!view.retry) {
            view.retry = trayButton("dc-btn dc-btn--ghost dashbase-upload-tray-retry", `retry:${item.id}`, () => {
                item.status = "queued";
                item.error = null;
                item.attempts = 0;
                paintNow();
                void pump();
            });
            node.append(view.retry);
        }
        setText(view.retry, ct("uploadTrayRetry"));
    } else {
        view.retry?.remove();
        view.retry = null;
    }
}

/** A cleanly finished recording folds its steps away; a failed step stays in view. */
function areStepsOpen(item: UploadItem): boolean {
    const asset = item.processing;
    return item.isExpanded ?? (asset?.status === "ready" && hasFailedStep(asset));
}

function paintStepsToggle(view: RowView, item: UploadItem, isFoldable: boolean, isOpen: boolean): void {
    if (!isFoldable) {
        view.stepsToggle?.remove();
        view.stepsToggle = null;
        return;
    }
    if (!view.stepsToggle) {
        view.stepsToggle = trayButton("dashbase-processing-toggle", `steps:${item.id}`, () => {
            item.isExpanded = !areStepsOpen(item);
            paintNow();
        });
        view.stepsToggle.append(el("span", ""), lucide(CHEVRON_DOWN));
        view.line.append(view.stepsToggle);
    }
    const toggle = view.stepsToggle;
    toggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
    toggle.setAttribute("aria-label", ctName("processingStepsLabel", item.name));
    if (toggle.firstElementChild instanceof HTMLElement) setText(toggle.firstElementChild, ct("processingStepsToggle"));
}

/** Null when the row shows no steps. */
function processingDetails(asset: ProcessingAsset, isExpanded: boolean): { note: string | null } | null {
    if (asset.steps.length === 0 || !isExpanded) return null;
    if (asset.status === "ready") return { note: hasFailedStep(asset) ? ct("processingStepFailedNote") : null };
    if (asset.status === "failed") return { note: null };
    if (asset.status !== "processing") return null;
    if (!asset.waitingFor) return { note: null };
    return { note: ct(asset.waitingFor === "cameras" ? "processingWaitingCameras" : "processingWaitingUpload") };
}
