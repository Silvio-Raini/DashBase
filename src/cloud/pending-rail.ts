import { syncEmptyState } from "../ui/empty-state.js";
import { syncDrawerA11y } from "../ui/mobile-drawer.js";
import { ApiError, api } from "./api.js";
import { confirmDeleteRecording } from "./confirm-delete.js";
import { ct, formatBytes } from "./copy.js";
import { appHref, NAVIGATE_EVENT, navigate } from "./navigation.js";
import { failedStepsLabel, PROCESSING_SETTLED_EVENT, PROCESSING_STARTED_EVENT } from "./processing-steps.js";

export interface PendingAsset {
    id: string;
    filename: string;
    status: "uploading" | "processing" | "ready" | "failed";
    byteSize: number;
    hasPoster: boolean;
    durationSec: number | null;
    description?: string;
    error?: string | null;
    failedSteps?: string[];
}

interface RailHooks {
    onDescribed: (id: string, description: string) => void;
    onRemoved: (id: string) => void;
}

let hooks: RailHooks | null = null;
let listed: PendingAsset[] = [];
let currentId: string | null = null;
const deleting = new Set<string>();
/** Per running load: ids deleted since that load started. */
const loads = new Set<Set<string>>();

export function hidePendingRail(): void {
    document.body.classList.remove("dashbase-pending", "dashbase-pending-queue");
    document.getElementById("dashbase-pending-list")?.remove();
    window.removeEventListener(PROCESSING_SETTLED_EVENT, onProcessingSettled);
    currentId = null;
    syncDrawerA11y();
}

/** Shows recordings waiting for review and returns the one to open. */
export async function showPendingRail(preferred: string | null, nextHooks: RailHooks): Promise<string | null> {
    hooks = nextHooks;
    document.body.classList.add("dashbase-pending");
    listed = await fetchPending();
    window.addEventListener(PROCESSING_SETTLED_EVENT, onProcessingSettled);
    const ready = listed.find((asset) => asset.status === "ready");
    // Preferred may be a non-front sibling; map it to the single listed capture row.
    const preferredListed = preferred ? await listedIdForPreferred(preferred, listed) : null;
    // An explicit recording that is not pending, such as a route opened from
    // the map, must not highlight a different row.
    currentId = preferred ? preferredListed : (ready?.id ?? null);
    paint();
    // Only ready clips open in the editor; failed ones stay selectable in the list.
    const selected = currentId ? listed.find((asset) => asset.id === currentId) : null;
    return selected?.status === "ready" ? selected.id : null;
}

async function fetchPending(): Promise<PendingAsset[]> {
    // Deleting the open recording reopens this list before the server has answered.
    const removed = new Set(deleting);
    loads.add(removed);
    try {
        const data = await api<{ assets: PendingAsset[] }>("/api/assets?surface=pending");
        // Uploading and processing stay on the upload tray until review can start.
        return data.assets.filter(
            (asset) => (asset.status === "ready" || asset.status === "failed") && !removed.has(asset.id),
        );
    } finally {
        loads.delete(removed);
    }
}

function onProcessingSettled(): void {
    void refreshPending();
}

/** Adds recordings that finished processing while this list was open. */
async function refreshPending(): Promise<void> {
    let next: PendingAsset[];
    try {
        next = await fetchPending();
    } catch {
        // The list catches up on the next visit.
        return;
    }
    if (!document.getElementById("dashbase-pending-list")) return;
    listed = next;
    const ready = listed.find((asset) => asset.status === "ready");
    const requested = new URLSearchParams(location.search).get("assets");
    if (!currentId && requested && listed.some((asset) => asset.id === requested && asset.status === "ready")) {
        // A retried recording is back at the address that is already open.
        window.dispatchEvent(new Event(NAVIGATE_EVENT));
        return;
    }
    if (!currentId && ready && !requested) {
        navigate(`/pending?assets=${encodeURIComponent(ready.id)}`, { replace: true });
        return;
    }
    paint();
}

async function listedIdForPreferred(preferred: string, listed: PendingAsset[]): Promise<string | null> {
    if (listed.some((asset) => asset.id === preferred)) return preferred;
    try {
        const group = await api<{ assets: { id: string }[] }>(`/api/assets/${preferred}/channels`);
        const ids = new Set(group.assets.map((asset) => asset.id));
        return listed.find((asset) => ids.has(asset.id))?.id ?? null;
    } catch {
        return null;
    }
}

function paint(): void {
    const sidebar = document.getElementById("sidebar");
    if (!sidebar) return;
    let list = document.getElementById("dashbase-pending-list");
    if (!list) {
        list = document.createElement("div");
        list.id = "dashbase-pending-list";
        list.className = "dashbase-pending-list";
        sidebar.append(list);
    }
    list.replaceChildren();
    const head = document.createElement("div");
    head.className = "dashbase-pending-head";
    const title = document.createElement("h2");
    title.textContent = ct("pending");
    // One row per capture, so the cameras of one recording count once.
    const count = document.createElement("span");
    count.className = "dashbase-pending-count";
    count.textContent = String(listed.length);
    head.append(title, count);
    list.append(head);
    const reviewingReady = listed.some((asset) => asset.id === currentId && asset.status === "ready");
    // On a phone the review list is the page until a ready clip opens.
    document.body.classList.toggle("dashbase-pending-queue", !reviewingReady);
    list.classList.toggle("is-empty", listed.length === 0);
    if (listed.length === 0) {
        list.append(emptyCard());
        syncEmptyState();
        syncDrawerA11y();
        return;
    }
    const rows = document.createElement("ul");
    for (const asset of listed) {
        rows.append(row(asset));
    }
    list.append(rows);
    syncEmptyState();
    syncDrawerA11y();
}

function emptyCard(): HTMLElement {
    const card = document.createElement("div");
    card.className = "dashbase-pending-empty";
    const heading = document.createElement("p");
    heading.className = "dashbase-pending-empty-title";
    heading.textContent = ct("emptyEditorPendingTitle");
    const hint = document.createElement("p");
    hint.className = "dashbase-pending-empty-hint";
    hint.textContent = ct("emptyEditorPendingHint");
    const action = document.createElement("a");
    action.className = "dc-btn dc-btn--primary";
    action.href = appHref("/library");
    action.textContent = ct("library");
    card.append(heading, hint, action);
    return card;
}

function row(asset: PendingAsset): HTMLLIElement {
    const item = document.createElement("li");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "dashbase-pending-row";
    if (asset.id === currentId) open.setAttribute("aria-current", "true");
    // Uploading/processing cannot play yet; failed stays clickable so the error is visible.
    if (asset.status === "uploading" || asset.status === "processing") open.disabled = true;
    if (asset.status === "failed") open.classList.add("is-failed");
    if (!asset.hasPoster) open.classList.add("is-text");
    if (asset.hasPoster) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = `/api/assets/${asset.id}/poster`;
        open.append(img);
    }
    const copy = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = asset.filename;
    const meta = document.createElement("small");
    const bits = [statusLabel(asset.status), formatBytes(asset.byteSize)];
    if (asset.durationSec) bits.push(`${Math.round(asset.durationSec)}s`);
    if (asset.status === "failed" && asset.error) bits.push(asset.error);
    else if (asset.description) bits.push(asset.description);
    meta.textContent = bits.join(" · ");
    copy.append(name, meta);
    const failedSteps = failedStepsLabel(asset.failedSteps);
    if (failedSteps) {
        const warning = document.createElement("small");
        warning.className = "dashbase-pending-warning";
        warning.textContent = failedSteps;
        copy.append(warning);
    }
    open.append(copy);
    open.addEventListener("click", () => {
        if (asset.id === currentId && asset.status === "ready") return;
        navigate(`/pending?assets=${encodeURIComponent(asset.id)}`);
    });
    const actions = document.createElement("div");
    actions.className = "dashbase-pending-actions";
    if (asset.status === "failed") {
        actions.append(
            iconButton(ct("retryProcessing"), (button) => {
                void retryAsset(asset.id, button);
            }),
        );
    }
    actions.append(
        iconButton(ct("description"), () => openDescribe(asset.id)),
        iconButton(ct("remove"), (button) => {
            void confirmDeleteRecording(asset, button).then((isConfirmed) => {
                if (isConfirmed) void removeAsset(asset.id, button);
            });
        }),
    );
    item.append(open, actions);
    return item;
}

function iconButton(label: string, onClick: (button: HTMLButtonElement) => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dashbase-pending-action";
    button.textContent = label;
    button.addEventListener("click", () => onClick(button));
    return button;
}

function statusLabel(status: PendingAsset["status"]): string {
    if (status === "uploading") return ct("uploading");
    if (status === "processing") return ct("processing");
    if (status === "failed") return ct("failed");
    return ct("ready");
}

async function retryAsset(id: string, button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    try {
        const result = await api<{ asset: PendingAsset | null }>(`/api/assets/${id}/retry`, {
            method: "POST",
            body: "{}",
        });
        const next = result.asset;
        if (next?.status === "processing") {
            listed = listed.filter((asset) => asset.id !== id);
            if (currentId === id) currentId = null;
            paint();
            window.dispatchEvent(new CustomEvent(PROCESSING_STARTED_EVENT, { detail: id }));
        } else if (next) {
            listed = listed.map((asset) => (asset.id === id ? { ...asset, ...next } : asset));
            paint();
            if (next.status === "ready") navigate(`/pending?assets=${encodeURIComponent(id)}`);
        }
    } catch (err) {
        button.disabled = false;
        const note = document.createElement("p");
        note.className = "dashbase-pending-error";
        note.textContent = err instanceof ApiError ? err.code : ct("error");
        document.getElementById("dashbase-pending-list")?.append(note);
    }
}

async function removeAsset(id: string, button: HTMLButtonElement): Promise<void> {
    const snapshot = listed.slice();
    const removed = listed.find((asset) => asset.id === id);
    if (!removed) return;
    const wasCurrent = id === currentId;
    button.disabled = true;
    deleting.add(id);
    for (const gone of loads) gone.add(id);
    listed = listed.filter((asset) => asset.id !== id);
    currentId = wasCurrent ? (listed.find((asset) => asset.status === "ready")?.id ?? null) : currentId;
    paint();
    hooks?.onRemoved(id);
    if (wasCurrent) {
        navigate(currentId ? `/pending?assets=${encodeURIComponent(currentId)}` : "/pending");
    }
    try {
        await api(`/api/assets/${id}`, { method: "DELETE" });
    } catch {
        for (const gone of loads) gone.delete(id);
        listed = snapshot;
        if (wasCurrent) currentId = id;
        paint();
        const note = document.createElement("p");
        note.className = "dashbase-pending-error";
        note.textContent = ct("error");
        document.getElementById("dashbase-pending-list")?.append(note);
    } finally {
        deleting.delete(id);
    }
}

function openDescribe(id: string): void {
    const asset = listed.find((item) => item.id === id);
    let modal = document.getElementById("dashbase-describe");
    if (!modal) {
        modal = document.createElement("div");
        modal.id = "dashbase-describe";
        modal.hidden = true;
        document.body.append(modal);
    }
    modal.className = "modal-overlay export-modal dashbase-describe-modal";
    const card = document.createElement("div");
    card.className = "modal-card export-modal-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    const title = document.createElement("h2");
    title.className = "export-modal-title";
    title.textContent = ct("description");
    const form = document.createElement("div");
    form.className = "dashbase-describe-form";
    const description = document.createElement("textarea");
    description.rows = 4;
    description.maxLength = 4000;
    description.value = asset?.description ?? "";
    description.placeholder = ct("description");
    const keywords = document.createElement("input");
    keywords.placeholder = ct("keywordsHint");
    const note = document.createElement("p");
    note.className = "dashbase-describe-note";
    const actions = document.createElement("div");
    actions.className = "dashbase-describe-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "dc-btn dc-btn--secondary";
    cancel.textContent = ct("close");
    const save = document.createElement("button");
    save.type = "button";
    save.className = "dc-btn dc-btn--primary";
    save.textContent = ct("save");
    actions.append(cancel, save);
    form.append(description, keywords, note, actions);
    card.append(title, form);
    modal.replaceChildren(card);
    modal.hidden = false;
    description.focus();
    const close = (): void => {
        if (modal) modal.hidden = true;
    };
    cancel.addEventListener("click", close);
    modal.onclick = (event) => {
        if (event.target === modal) close();
    };
    void api<{ asset: PendingAsset & { tags?: string[] } }>(`/api/assets/${id}`)
        .then((loaded) => {
            description.value = loaded.asset.description ?? "";
            keywords.value = (loaded.asset.tags ?? []).join(", ");
        })
        .catch(() => undefined);
    save.addEventListener("click", () => {
        void persistDescription(id, description, keywords, note, save, close);
    });
}

async function persistDescription(
    id: string,
    description: HTMLTextAreaElement,
    keywords: HTMLInputElement,
    note: HTMLElement,
    saveBtn: HTMLButtonElement,
    close: () => void,
): Promise<void> {
    const text = description.value.trim();
    if (!text) {
        note.textContent = ct("descriptionRequired");
        return;
    }
    const names = keywords.value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
    saveBtn.disabled = true;
    note.textContent = ct("saving");
    try {
        await api(`/api/assets/${id}`, { method: "PATCH", body: JSON.stringify({ description: text }) });
        try {
            await api(`/api/assets/${id}/tags`, { method: "PUT", body: JSON.stringify({ names }) });
        } catch {
            // Tags are optional; the description is enough to unblock Freischalten.
        }
        const rowAsset = listed.find((item) => item.id === id);
        if (rowAsset) rowAsset.description = text;
        hooks?.onDescribed(id, text);
        paint();
        close();
    } catch (err: unknown) {
        note.textContent = err instanceof ApiError ? err.code : ct("error");
    } finally {
        saveBtn.disabled = false;
    }
}
