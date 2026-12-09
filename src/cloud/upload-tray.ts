import { ct, formatBytes } from "./copy.js";
import { ensureStoragePathForUpload, storagePathMessage } from "./storage-path.js";
import { ApiError } from "./api.js";
import { uploadFile } from "./upload.js";

type ItemStatus = "queued" | "uploading" | "done" | "failed";

interface UploadItem {
    id: string;
    file: File;
    kind: "original" | "sidecar";
    status: ItemStatus;
    ratio: number;
    error: string | null;
}

let items: UploadItem[] = [];
let batchId: string | null = null;
let pumping = false;
let collapsed = false;
let root: HTMLElement | null = null;
let paintFrame = 0;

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
                kind: isSidecar(file.name) ? "sidecar" : "original",
                status: "queued",
                ratio: 0,
                error: null,
            });
        }
        collapsed = false;
        paintNow();
        void pump();
    })();
}

function isSidecar(filename: string): boolean {
    return /\.(gpx|nmea|txt|csv|kml|srt|log)$/i.test(filename);
}

async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
        while (true) {
            const item = items.find((row) => row.status === "queued");
            if (!item) break;
            item.status = "uploading";
            item.ratio = 0;
            paintNow();
            try {
                await uploadFile(
                    item.file,
                    item.kind,
                    (ratio) => {
                        item.ratio = ratio;
                        schedulePaint();
                    },
                    batchId ?? undefined,
                );
                item.status = "done";
                item.ratio = 1;
            } catch (err) {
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
        pumping = false;
        batchId = items.some((row) => row.status === "queued" || row.status === "uploading") ? batchId : null;
        paintNow();
    }
}

function schedulePaint(): void {
    if (paintFrame) return;
    paintFrame = requestAnimationFrame(() => {
        paintFrame = 0;
        paintNow();
    });
}

function ensureRoot(): HTMLElement {
    if (root?.isConnected) return root;
    root = document.createElement("aside");
    root.id = "dashbase-upload-tray";
    root.className = "dashbase-upload-tray";
    root.hidden = true;
    document.body.append(root);
    return root;
}

function paintNow(): void {
    const host = ensureRoot();
    const previousBody = host.querySelector(".dashbase-upload-tray-body");
    const scrollTop = previousBody instanceof HTMLElement ? previousBody.scrollTop : 0;
    if (items.length === 0) {
        host.hidden = true;
        host.replaceChildren();
        return;
    }
    host.hidden = false;
    host.classList.toggle("is-collapsed", collapsed);

    const active = items.filter((row) => row.status === "queued" || row.status === "uploading").length;
    const failed = items.filter((row) => row.status === "failed").length;
    const done = items.filter((row) => row.status === "done").length;
    const current = Math.min(items.length, done + failed + (active > 0 ? 1 : 0));

    const head = document.createElement("div");
    head.className = "dashbase-upload-tray-head";
    const title = document.createElement("strong");
    title.textContent =
        active > 0
            ? ct("uploadTrayProgress").replace("{done}", String(current)).replace("{total}", String(items.length))
            : failed > 0
              ? ct("uploadTrayFinishedWithErrors")
              : ct("uploadTrayFinished");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "dashbase-upload-tray-icon";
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
    dismiss.setAttribute("aria-label", ct("close"));
    dismiss.textContent = "×";
    dismiss.disabled = active > 0;
    dismiss.addEventListener("click", () => {
        if (active > 0) return;
        items = [];
        batchId = null;
        paintNow();
    });
    head.append(title, toggle, dismiss);

    const body = document.createElement("div");
    body.className = "dashbase-upload-tray-body";
    body.hidden = collapsed;
    for (const item of items) body.append(row(item));

    const foot = document.createElement("div");
    foot.className = "dashbase-upload-tray-foot";
    foot.hidden = collapsed || active > 0;
    if (!foot.hidden) {
        const openPending = document.createElement("button");
        openPending.type = "button";
        openPending.className = "dc-btn dc-btn--primary";
        openPending.textContent = ct("pending");
        openPending.addEventListener("click", () => {
            items = items.filter((row) => row.status === "failed");
            paintNow();
            location.hash = "/pending";
        });
        foot.append(openPending);
    }

    host.replaceChildren(head, body, foot);
    if (scrollTop > 0) body.scrollTop = scrollTop;
}

function row(item: UploadItem): HTMLElement {
    const node = document.createElement("div");
    node.className = "dashbase-upload-tray-row";
    node.dataset.status = item.status;
    const name = document.createElement("span");
    name.className = "dashbase-upload-tray-name";
    name.textContent = item.file.name;
    name.title = item.file.name;
    const meta = document.createElement("span");
    meta.className = "dashbase-upload-tray-meta";
    if (item.status === "queued") meta.textContent = ct("uploadTrayQueued");
    else if (item.status === "uploading") meta.textContent = `${Math.round(item.ratio * 100)}%`;
    else if (item.status === "done") meta.textContent = ct("ready");
    else meta.textContent = item.error ?? ct("failed");
    const bar = document.createElement("div");
    bar.className = "dashbase-upload-tray-bar";
    bar.setAttribute("aria-hidden", "true");
    const fill = document.createElement("i");
    fill.style.width = `${Math.round((item.status === "done" ? 1 : item.ratio) * 100)}%`;
    bar.append(fill);
    const size = document.createElement("small");
    size.textContent = formatBytes(item.file.size);
    node.append(name, meta, bar, size);
    if (item.status === "failed") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "dc-btn dc-btn--ghost dashbase-upload-tray-retry";
        retry.textContent = ct("uploadTrayRetry");
        retry.addEventListener("click", () => {
            item.status = "queued";
            item.error = null;
            paintNow();
            void pump();
        });
        node.append(retry);
    }
    return node;
}
