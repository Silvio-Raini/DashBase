import { createLogger } from "../log.js";
import { channelLabel, ct, ctName, formatBytes } from "./copy.js";
import { el } from "./elements.js";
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
    processingStepList,
} from "./processing-steps.js";
import { ensureStoragePathForUpload, storagePathMessage } from "./storage-path.js";
import { ApiError } from "./api.js";
import { announceQueuedFiles, uploadFile } from "./upload.js";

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
}

const FILE_ATTEMPTS = 5;
const POLL_MS = 2500;
/** Well inside the server's lease on an announced queue. */
const ANNOUNCE_MS = 60_000;
/** Up to this many recordings show their steps even before they start. */
const ALWAYS_EXPANDED = 3;
const DISMISSED_KEY = "dashbase-processing-dismissed";

const log = createLogger("upload-tray");

let items: UploadItem[] = [];
let batchId: string | null = null;
let pumping = false;
let collapsed = false;
let root: HTMLElement | null = null;
let paintFrame = 0;
let unloadArmed = false;
let pollTimer = 0;
let isPolling = false;
let pollAgain = false;
let isWatching = false;
let isListening = false;
let hasPollFailed = false;
let dismissed: Set<string> | null = null;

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
    if (!root || items.length === 0) return;
    document.body.append(root);
    root.hidden = false;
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
            collapsed = false;
            isWatching = true;
            void poll();
        });
    }
    if (isSignedIn === isWatching) return;
    isWatching = isSignedIn;
    if (isSignedIn) {
        void poll();
        return;
    }
    window.clearTimeout(pollTimer);
    items = items.filter((item) => item.status !== "processing" && item.file != null);
    if (root) paintNow();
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

function queuedNames(): string[] {
    return items.filter((row) => row.status === "queued").map((row) => row.name);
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
    if (pumping) return;
    pumping = true;
    batchId ??= crypto.randomUUID();
    const batch = batchId;
    let announced = false;
    let heartbeat: Promise<void> = Promise.resolve();
    const timer = window.setInterval(() => {
        const names = items.filter(isUploading).map((row) => row.name);
        if (announced && names.length > 0) heartbeat = heartbeat.then(() => announce(batch, names));
    }, ANNOUNCE_MS);
    try {
        while (true) {
            const queued = items.filter((row) => row.status === "queued");
            // GPS files go first, so each recording finds its track right away.
            const item = queued.find((row) => row.kind === "sidecar") ?? queued[0];
            if (!item?.file) break;
            item.status = "uploading";
            item.ratio = 0;
            paintNow();
            try {
                item.assetId = await uploadFile(
                    item.file,
                    item.kind,
                    (ratio) => {
                        item.ratio = ratio;
                        schedulePaint();
                    },
                    batch,
                    () => {
                        const names = queuedNames();
                        if (names.length > 0) announced = true;
                        return names;
                    },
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
                    paintNow();
                    continue;
                }
                if (isRetryableUploadError(err) && item.attempts + 1 < FILE_ATTEMPTS) {
                    item.attempts += 1;
                    item.status = "queued";
                    item.error = null;
                    paintNow();
                    await sleep(400 * 2 ** (item.attempts - 1));
                    continue;
                }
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
            paintNow();
        }
    } finally {
        window.clearInterval(timer);
        pumping = false;
        batchId = items.some(isUploading) ? batchId : null;
        paintNow();
        if (announced) void heartbeat.then(() => announce(batch, []));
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
        ...items.flatMap((item) => (item.status === "processing" && item.assetId ? [item.assetId] : [])),
        ...hidden,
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
    for (const asset of assets) {
        if (asset.status !== "processing" || known.has(asset.id) || dismissedIds().has(asset.id)) continue;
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
        };
        applyStatus(item, asset);
        kept.push(item);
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
    // Repainting an unchanged tray would drop keyboard focus.
    if (before !== after) paintNow();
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

function schedulePaint(): void {
    if (paintFrame) return;
    paintFrame = requestAnimationFrame(() => {
        paintFrame = 0;
        paintNow();
    });
}

function ensureRoot(): HTMLElement {
    if (root?.isConnected) {
        // Keep the tray last among body children so it stacks above the shell
        // after a page switch rebuilds other fixed layers.
        if (document.body.lastElementChild !== root) document.body.append(root);
        return root;
    }
    root = document.createElement("aside");
    root.id = "dashbase-upload-tray";
    root.className = "dashbase-upload-tray";
    root.hidden = true;
    document.body.append(root);
    return root;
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

function paintNow(): void {
    const host = ensureRoot();
    const previousBody = host.querySelector(".dashbase-upload-tray-body");
    const scrollTop = previousBody instanceof HTMLElement ? previousBody.scrollTop : 0;
    const focused =
        document.activeElement instanceof HTMLElement && host.contains(document.activeElement)
            ? document.activeElement.dataset.focus
            : undefined;
    if (items.length === 0) {
        host.hidden = true;
        host.replaceChildren();
        return;
    }
    host.hidden = false;
    host.classList.toggle("is-collapsed", collapsed);

    const active = items.filter(isUploading).length;
    const failed = items.filter((row) => row.status === "failed").length;
    const processing = items.filter((row) => row.status === "processing").length;
    const isTracked = items.some((row) => (row.processing?.steps.length ?? 0) > 0);
    const current = Math.min(items.length, items.length - active + (active > 0 ? 1 : 0));

    const head = document.createElement("div");
    head.className = "dashbase-upload-tray-head";
    const title = document.createElement("strong");
    if (active > 0) {
        title.textContent = ct("uploadTrayProgress")
            .replace("{done}", String(current))
            .replace("{total}", String(items.length));
    } else if (processing > 0) title.textContent = ctName("processingTrayActive", String(processing));
    else if (isTracked) {
        title.textContent = ct(items.some(hasErrors) ? "processingTrayFinishedWithErrors" : "processingTrayFinished");
    } else title.textContent = ct(failed > 0 ? "uploadTrayFinishedWithErrors" : "uploadTrayFinished");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "dashbase-upload-tray-icon";
    toggle.dataset.focus = "toggle";
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", collapsed ? ct("uploadTrayExpand") : ct("uploadTrayCollapse"));
    toggle.textContent = collapsed ? "▴" : "▾";
    toggle.addEventListener("click", () => {
        collapsed = !collapsed;
        paintNow();
    });
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "dashbase-upload-tray-icon";
    dismiss.dataset.focus = "dismiss";
    dismiss.setAttribute("aria-label", ct("close"));
    dismiss.textContent = "×";
    dismiss.disabled = active > 0;
    dismiss.addEventListener("click", () => {
        if (active > 0) return;
        // Processing goes on unseen; the poll still reports when it ends.
        for (const item of items) {
            if (item.status === "processing" && item.assetId) dismissedIds().add(item.assetId);
        }
        saveDismissed();
        items = [];
        batchId = null;
        paintNow();
    });
    head.append(title, toggle, dismiss);

    const body = document.createElement("div");
    body.className = "dashbase-upload-tray-body";
    body.hidden = collapsed;
    if (processing > 0) body.append(el("p", "dashbase-processing-hint", ct("processingTrayHint")));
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
    for (const item of ordered) {
        const isGrouped = item.processing != null && (groupSizes.get(item.processing.group) ?? 0) > 1;
        body.append(row(item, isGrouped, item.processing != null && expanded.has(item.processing)));
    }

    const foot = document.createElement("div");
    foot.className = "dashbase-upload-tray-foot";
    const canOpenPending =
        processing === 0 ||
        items.some((item) => item.kind === "original" && (item.status === "done" || item.status === "unprocessed"));
    foot.hidden = collapsed || active > 0 || !canOpenPending;
    if (!foot.hidden) {
        const openPending = document.createElement("button");
        openPending.type = "button";
        openPending.className = "dc-btn dc-btn--primary";
        openPending.dataset.focus = "pending";
        openPending.textContent = ct("pending");
        openPending.addEventListener("click", () => {
            items = items.filter((row) => row.status === "failed" || row.status === "processing");
            paintNow();
            navigate("/pending");
        });
        foot.append(openPending);
    }

    host.replaceChildren(head, body, foot);
    if (scrollTop > 0) body.scrollTop = scrollTop;
    if (focused) host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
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

function row(item: UploadItem, isGrouped: boolean, isExpanded: boolean): HTMLElement {
    const node = document.createElement("div");
    node.className = "dashbase-upload-tray-row";
    node.dataset.status = item.status;
    const name = document.createElement("span");
    name.className = "dashbase-upload-tray-name";
    name.textContent = item.name;
    name.title = item.name;
    const meta = document.createElement("span");
    meta.className = "dashbase-upload-tray-meta";
    meta.textContent = metaLabel(item);
    const bar = document.createElement("div");
    bar.className = "dashbase-upload-tray-bar";
    bar.setAttribute("aria-hidden", "true");
    const fill = document.createElement("i");
    const isFull = item.status === "done" || item.status === "unprocessed";
    fill.style.width = `${Math.round((isFull ? 1 : item.ratio) * 100)}%`;
    bar.append(fill);
    const size = document.createElement("small");
    const camera = isGrouped ? channelLabel(item.processing?.channel) : null;
    size.textContent = camera ? `${camera} · ${formatBytes(item.size)}` : formatBytes(item.size);
    node.append(name, meta, bar, size);
    if (item.processing) node.append(...processingDetails(item.processing, isExpanded));
    if (item.status === "failed") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "dc-btn dc-btn--ghost dashbase-upload-tray-retry";
        retry.dataset.focus = `retry:${item.id}`;
        retry.textContent = ct("uploadTrayRetry");
        retry.addEventListener("click", () => {
            item.status = "queued";
            item.error = null;
            item.attempts = 0;
            paintNow();
            void pump();
        });
        node.append(retry);
    }
    return node;
}

function processingDetails(asset: ProcessingAsset, isExpanded: boolean): HTMLElement[] {
    if (asset.steps.length === 0) return [];
    if (asset.status === "ready") {
        if (!hasFailedStep(asset)) return [];
        return [processingStepList(asset), el("p", "dashbase-processing-note", ct("processingStepFailedNote"))];
    }
    if (asset.status !== "processing") return [];
    const nodes: HTMLElement[] = [];
    if (!isExpanded) return [];
    nodes.push(processingStepList(asset));
    if (asset.waitingFor) {
        const key = asset.waitingFor === "cameras" ? "processingWaitingCameras" : "processingWaitingUpload";
        nodes.push(el("p", "dashbase-processing-note", ct(key)));
    }
    return nodes;
}
