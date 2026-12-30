import { createLogger } from "../log.js";
import { activePlayer, dom } from "../ui/dom.js";
import { formatTime } from "../ui/format.js";
import { cancelDeleteConfirmation } from "../ui/confirm-delete-modal.js";
import { activateModal, deactivateModal, wireBackdropDismiss } from "../ui/modal-helper.js";
import { notify } from "../ui/notifications.js";
import { ApiError, api } from "./api.js";
import { confirmDeletePlate } from "./confirm-delete.js";
import { channelLabel, ct, ctName, formatPercent } from "./copy.js";
import { type ButtonVariant, button, el, ICONS, iconAction, lucide } from "./elements.js";
import { NAVIGATE_EVENT } from "./navigation.js";
import { plateBadge, plateCountryName } from "./plate-badge.js";
import { PLATE_SURE_CONFIDENCE, type PlateBox, type PlaybackPlateReading } from "./plate-hit.js";
import { refreshEditorPlateHover, setEditorPlateActions } from "./plate-hover-editor.js";
import { plateStartSec } from "./plate-moment.js";
import type { PlatePlayer } from "./plate-player.js";
import {
    groupPlateVehicles,
    otherRecordingIds,
    type PlateSighting,
    type PlateVehicle,
    plateOrigin,
} from "./plate-vehicles.js";
import "./plate-badge.css";
import "./plate-editor.css";

interface EditorPlateReading {
    id: string;
    number: string;
    country: string | null;
    city: string | null;
    regionCode?: string | null;
    regionName?: string | null;
    parentRegion?: string | null;
    confidence: number;
    startSec?: number | null;
    endSec?: number | null;
    box: PlateBox;
    corrected: boolean;
    restorable?: boolean;
}

interface PlateListResponse {
    width?: number | null;
    height?: number | null;
    readings?: EditorPlateReading[];
}

interface PlateSource {
    assetId: string;
    width: number | null;
    height: number | null;
    readings: EditorPlateReading[];
}

type ListedPlate = PlateSighting<EditorPlateReading>;

interface ListedVehicle extends PlateVehicle<EditorPlateReading> {
    /** Values shown for the whole vehicle. */
    reading: EditorPlateReading;
    /** The first sighting the player can show. */
    target: ListedPlate;
}

interface PlateFields {
    number: string;
    country: string | null;
    city: string | null;
}

interface Placement {
    assetId: string;
    /** Null while no player shows the recording. */
    shownAtSec: number | null;
    body: { startSec: number; endSec: number; box: PlateBox };
}

interface PlateDialog {
    root: HTMLElement;
    count: HTMLElement;
    hint: HTMLElement;
    add: HTMLButtonElement;
    close: HTMLButtonElement;
    body: HTMLElement;
    status: HTMLElement;
    /** Reading id being edited, or ADD_KEY. */
    editing: string | null;
    /** Reading whose form opens once the list is loaded. */
    wanted: string | null;
    /** True while a delete confirmation sits above the dialog. */
    isConfirming: boolean;
    dismiss: () => void;
}

interface PlateSession {
    assetId: string;
    opener: HTMLButtonElement;
    openerCount: HTMLElement;
    phase: "loading" | "failed" | "ready";
    sources: PlateSource[];
    player: PlatePlayer | null;
    isSaving: boolean;
    loadToken: number;
    dialog: PlateDialog | null;
}

interface PlateForm {
    form: HTMLFormElement;
    first: HTMLInputElement;
    actions: HTMLElement;
}

const log = createLogger("plate-editor");
const ADD_KEY = "new";
const ROUTE_EVENTS = ["popstate", NAVIGATE_EVENT, "hashchange"] as const;
/** Keeps plates of separate trips in trip order. */
const TRIP_ORDER_STEP = 1e7;

let session: PlateSession | null = null;

export function hideEditorPlateReadings(): void {
    if (session) closeDialog(session);
    session = null;
    setEditorPlateActions(null);
    document.getElementById("dashbase-plate-editor-host")?.remove();
}

/** Puts the button for this recording's plates into the editor sidebar. */
export function showEditorPlateReadings(assetId: string): void {
    hideEditorPlateReadings();
    const host = el("div", "dashbase-plate-editor-host");
    host.id = "dashbase-plate-editor-host";
    const opener = el("button", "dc-btn dc-btn--secondary dashbase-plate-opener");
    opener.type = "button";
    opener.id = "dashbase-plate-opener";
    opener.setAttribute("aria-haspopup", "dialog");
    const openerCount = el("span", "dashbase-plate-count");
    const chevron = lucide(ICONS.chevronRight);
    chevron.classList.add("dashbase-plate-opener-chevron");
    opener.append(
        lucide(ICONS.plate),
        el("span", "dashbase-plate-opener-label", ct("editorPlates")),
        openerCount,
        chevron,
    );
    host.append(opener);
    mountHost(host);

    const next: PlateSession = {
        assetId,
        opener,
        openerCount,
        phase: "loading",
        sources: [],
        player: null,
        isSaving: false,
        loadToken: 0,
        dialog: null,
    };
    session = next;
    setEditorPlateActions((id, reading) =>
        sourceIds(next).includes(id)
            ? {
                  edit: () => editFromPlayer(next, reading.id),
                  remove: () => void removePlate(next, id, reading, dom.playerBar.play),
              }
            : null,
    );
    opener.addEventListener("click", () => openDialog(next));
    paint(next);
    void load(next);
}

/** Enables jumps into the video and adds the plates of the other cameras. */
export function bindEditorPlatePlayer(player: PlatePlayer): void {
    const current = session;
    if (!current || !player.assetIds.includes(current.assetId)) return;
    const known = sourceIds(current).join(",");
    current.player = player;
    if (sourceIds(current).join(",") !== known) {
        void load(current);
        return;
    }
    repaintKeepingEdits(current);
}

function editFromPlayer(current: PlateSession, readingId: string): void {
    if (session !== current || current.dialog) return;
    openDialog(current, { returnFocus: dom.playerBar.play, wanted: readingId });
    if (current.phase === "failed" || (current.phase === "ready" && !findVehicle(current, readingId))) {
        void load(current);
        return;
    }
    openWanted(current);
}

function findVehicle(current: PlateSession, readingId: string): ListedVehicle | undefined {
    return listedVehicles(current).find(({ sightings }) => sightings.some(({ reading }) => reading.id === readingId));
}

function openWanted(current: PlateSession): void {
    const dialog = current.dialog;
    if (!dialog?.wanted || current.phase !== "ready") return;
    const plate = findVehicle(current, dialog.wanted);
    dialog.wanted = null;
    if (plate) startEditing(current, plate);
    else refreshEditorPlateHover();
}

/**
 * Deletes the whole vehicle, the same unit the dialog edits. An open dialog
 * reports the outcome itself; otherwise a toast does.
 */
async function removePlate(
    current: PlateSession,
    assetId: string,
    reading: Pick<PlaybackPlateReading, "number" | "country"> & { id: string },
    opener: HTMLElement,
): Promise<void> {
    if (session !== current || current.isSaving) return;
    const asking = current.dialog;
    if (asking) asking.isConfirming = true;
    const isConfirmed = await confirmDeletePlate(
        reading.number,
        reading.country ? plateCountryName(reading.country) : undefined,
        opener,
    );
    if (asking) asking.isConfirming = false;
    if (!isConfirmed || session !== current || current.isSaving) return;
    const dialog = current.dialog;
    const error = dialog?.body.querySelector<HTMLElement>(".dashbase-plate-form-error") ?? null;
    if (error) error.hidden = true;
    if (dialog) {
        setBusy(current, dialog, true);
        setStatus(dialog, "");
    } else current.isSaving = true;

    let failure: { status: number } | null = null;
    try {
        if (current.phase !== "ready") await refreshSources(current);
        if (session !== current) return;
        const query = new URLSearchParams();
        const plate = findVehicle(current, reading.id);
        for (const id of plate ? otherRecordingIds(plate, assetId) : []) query.append("alsoReadingIds", id);
        const path = platesPath(assetId, reading.id);
        const also = query.toString();
        const { deleted } = await api<{ deleted?: string[] }>(also ? `${path}?${also}` : path, {
            method: "DELETE",
        });
        const gone = new Set(deleted ?? [reading.id]);
        for (const source of current.sources) {
            source.readings = source.readings.filter((row) => !gone.has(row.id));
        }
    } catch (err: unknown) {
        failure = { status: err instanceof ApiError ? err.status : 0 };
        log.warn("plate delete failed", failure);
    }
    if (session !== current) return;
    // Also after a failure: a newer read may have replaced the stored ids.
    refreshEditorPlateHover();

    if (dialog && current.dialog === dialog) {
        // A missing reading was replaced by a newer read, so only a fresh list helps.
        if (failure && failure.status !== 404 && error) {
            setBusy(current, dialog, false);
            error.textContent = ct("plateDeleteFailed");
            error.hidden = false;
            focusInDialog(dialog, opener);
            return;
        }
        await refreshSources(current);
        if (session !== current) return;
        current.isSaving = false;
        paint(current);
        if (current.dialog === dialog) {
            if (failure) setStatus(dialog, ct("plateDeleteFailed"));
            else setStatus(dialog, ct("plateDeleted"), "ok");
            focusInDialog(dialog);
            return;
        }
    } else {
        current.isSaving = false;
        paint(current);
        void load(current);
    }
    if (failure) notify({ severity: "error", messageKey: "player.plate.deleteFailed" });
    else notify({ severity: "info", messageKey: "player.plate.deleted" });
}

function sourceIds(current: PlateSession): string[] {
    const others = current.player?.assetIds.filter((id) => id !== current.assetId) ?? [];
    return [current.assetId, ...others];
}

/** Stays outside the scrolling details, so the button is in view without scrolling. */
function mountHost(host: HTMLElement): void {
    const rail = document.getElementById("dashbase-library-detail");
    if (rail) {
        const head = rail.querySelector(".dashbase-library-detail-head");
        if (head) head.after(host);
        else rail.prepend(host);
        return;
    }
    const pending = document.getElementById("dashbase-pending-list");
    if (pending) pending.before(host);
    else document.getElementById("sidebar")?.append(host);
}

function platesPath(assetId: string, readingId?: string): string {
    const base = `/api/assets/${encodeURIComponent(assetId)}/plates`;
    return readingId ? `${base}/${encodeURIComponent(readingId)}` : base;
}

async function fetchSources(current: PlateSession): Promise<PlateSource[]> {
    return Promise.all(
        sourceIds(current).map(async (assetId) => {
            const listed = await api<PlateListResponse>(platesPath(assetId));
            return {
                assetId,
                width: listed.width ?? null,
                height: listed.height ?? null,
                readings: Array.isArray(listed.readings) ? listed.readings.filter(isReading) : [],
            };
        }),
    );
}

/** Resolves false when a newer load or another recording took over. */
async function refreshSources(current: PlateSession): Promise<boolean> {
    const token = ++current.loadToken;
    let sources: PlateSource[] | null = null;
    try {
        sources = await fetchSources(current);
    } catch {
        sources = null;
    }
    if (session !== current || token !== current.loadToken) return false;
    if (sources) current.sources = sources;
    current.phase = sources ? "ready" : "failed";
    return true;
}

async function load(current: PlateSession): Promise<void> {
    if (current.phase === "failed") {
        current.phase = "loading";
        paint(current);
    }
    if (!(await refreshSources(current))) return;
    repaintKeepingEdits(current);
    openWanted(current);
}

function repaintKeepingEdits(current: PlateSession): void {
    if (current.dialog?.editing && current.phase === "ready") paintChrome(current);
    else paint(current);
}

function listedVehicles(current: PlateSession): ListedVehicle[] {
    const order = ({ assetId, reading }: ListedPlate): number => {
        const start = plateStartSec(reading);
        if (start === null) return Number.POSITIVE_INFINITY;
        const location = current.player?.locate(assetId, reading);
        if (location?.kind === "located") return location.tripIndex * TRIP_ORDER_STEP + location.contentSec;
        // Plates cut from the start stay above the visible ones.
        return current.player &&
            current.player.locate(assetId, { startSec: start, endSec: Number.MAX_SAFE_INTEGER }).kind === "located"
            ? start - TRIP_ORDER_STEP
            : Number.MAX_SAFE_INTEGER;
    };
    const sorted = allSightings(current)
        .map((plate) => ({ plate, at: order(plate) }))
        .sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1))
        .map(({ plate }) => plate);
    return groupPlateVehicles(sorted)
        .map((vehicle) => {
            const shown = vehicle.sightings.find(
                ({ assetId, reading }) => current.player?.locate(assetId, reading).kind === "located",
            );
            const target = shown ?? vehicle.sightings[0]!;
            const readings = vehicle.sightings.map(({ reading }) => reading);
            const lead = vehicle.lead.reading;
            const located = lead.regionName ? lead : (readings.find((reading) => reading.regionName) ?? lead);
            const reading: EditorPlateReading = {
                ...lead,
                city: lead.city ?? readings.find((other) => other.city)?.city ?? null,
                regionCode: located.regionCode ?? null,
                regionName: located.regionName ?? null,
                parentRegion: located.parentRegion ?? null,
                restorable: readings.some((other) => other.restorable),
            };
            return { vehicle: { ...vehicle, reading, target }, at: order(target) };
        })
        .sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1))
        .map(({ vehicle }) => vehicle);
}

function allSightings(current: PlateSession): ListedPlate[] {
    return current.sources.flatMap((source) =>
        source.readings.map((reading) => ({ assetId: source.assetId, reading })),
    );
}

function plateCount(current: PlateSession): number {
    return groupPlateVehicles(allSightings(current)).length;
}

function paintChrome(current: PlateSession): void {
    const isReady = current.phase === "ready";
    const total = plateCount(current);
    current.opener.dataset.phase = current.phase;
    current.openerCount.textContent = isReady ? String(total) : current.phase === "failed" ? "!" : "…";
    if (isReady) current.opener.setAttribute("aria-label", `${ct("editorPlates")} ${total}`);
    else {
        const note = ct(current.phase === "failed" ? "editorPlatesFailed" : "editorPlatesLoading");
        current.opener.setAttribute("aria-label", `${ct("editorPlates")}: ${note}`);
    }
    const dialog = current.dialog;
    if (!dialog) return;
    dialog.count.hidden = !isReady;
    dialog.count.textContent = String(total);
    dialog.hint.hidden = !isReady || total === 0 || !current.player;
    dialog.root.dataset.compact = String(!isReady || (total === 0 && !dialog.editing));
    // The empty state carries its own add action.
    dialog.add.hidden = !isReady || total === 0 || dialog.editing === ADD_KEY;
    dialog.add.disabled = current.isSaving;
}

function paint(current: PlateSession): void {
    const dialog = current.dialog;
    if (!dialog) {
        paintChrome(current);
        return;
    }
    const hadFocus = dialog.body.contains(document.activeElement);
    const scrollTop = dialog.body.scrollTop;
    dialog.editing = null;
    paintChrome(current);
    dialog.body.setAttribute("aria-busy", String(current.phase === "loading"));
    dialog.body.replaceChildren(bodyContent(current));
    dialog.body.scrollTop = scrollTop;
    if (hadFocus) focusInDialog(dialog);
}

function focusInDialog(dialog: PlateDialog, target?: HTMLElement | null): void {
    (target ?? dialog.body.querySelector<HTMLElement>("button:not(:disabled)") ?? dialog.close).focus({
        preventScroll: true,
    });
}

function bodyContent(current: PlateSession): HTMLElement {
    if (current.phase === "loading") {
        const box = el("div", "dashbase-plate-state dashbase-plate-state--loading");
        box.setAttribute("role", "status");
        const spinner = el("span", "dashbase-plate-spinner");
        spinner.setAttribute("aria-hidden", "true");
        box.append(spinner, el("p", "dashbase-plate-state-text", ct("editorPlatesLoading")));
        return box;
    }
    if (current.phase === "failed") {
        const box = el("div", "dashbase-plate-state dashbase-plate-state--error");
        const text = el("p", "dashbase-plate-state-title", ct("editorPlatesFailed"));
        text.setAttribute("role", "alert");
        box.append(
            text,
            button(ct("retryProcessing"), () => void load(current)),
        );
        return box;
    }
    const plates = listedVehicles(current);
    if (plates.length === 0) {
        const box = el("div", "dashbase-plate-state dashbase-plate-editor-empty");
        const mark = el("span", "dashbase-plate-state-icon");
        mark.append(lucide(ICONS.plate));
        box.append(
            mark,
            el("p", "dashbase-plate-state-title", ct("emptyEditorPlates")),
            el("p", "dashbase-plate-state-text", ct("emptyEditorPlatesHint")),
            addButton(current, "primary"),
        );
        return box;
    }
    const list = el("ul", "dashbase-plate-list");
    // Safari drops list semantics from unstyled lists.
    list.setAttribute("role", "list");
    for (const plate of plates) list.append(plateRow(current, plate));
    return list;
}

function addButton(current: PlateSession, variant: ButtonVariant): HTMLButtonElement {
    const add = button(ct("addPlate"), () => startAdding(current), variant);
    add.classList.add("dashbase-plate-add");
    add.prepend(lucide(ICONS.plus));
    return add;
}

function openDialog(
    current: PlateSession,
    { returnFocus = current.opener, wanted = null }: { returnFocus?: HTMLElement; wanted?: string | null } = {},
): void {
    if (session !== current || current.dialog) return;
    const root = el("div", "modal-overlay dashbase-plate-modal");
    root.id = "dashbase-plate-editor";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "dashbase-plate-editor-title");
    root.tabIndex = -1;

    const card = el("div", "modal-card dashbase-plate-modal-card");
    const head = el("header", "dashbase-plate-modal-head");
    const titles = el("div", "dashbase-plate-modal-titles");
    const titleRow = el("div", "dashbase-plate-modal-title-row");
    const title = el("h2", "dashbase-plate-modal-title", ct("editorPlates"));
    title.id = "dashbase-plate-editor-title";
    const count = el("span", "dashbase-plate-count");
    titleRow.append(title, count);
    const hint = el("p", "dashbase-plate-editor-hint", ct("editorPlatesHint"));
    titles.append(titleRow, hint);
    const add = addButton(current, "secondary");
    add.setAttribute("aria-label", ct("addPlate"));
    add.replaceChildren(
        lucide(ICONS.plus),
        el("span", "dashbase-plate-add-long", ct("addPlate")),
        el("span", "dashbase-plate-add-short", ct("addPlateShort")),
    );
    const close = iconAction(ct("close"), ICONS.close, () => closeDialog(current));
    close.classList.add("dashbase-plate-close");
    head.append(titles, add, close);

    const body = el("div", "dashbase-plate-modal-body");
    const status = el("p", "dashbase-plate-editor-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    card.append(head, body, status);
    root.append(card);
    document.body.append(root);

    const dialog: PlateDialog = {
        root,
        count,
        hint,
        add,
        close,
        body,
        status,
        editing: null,
        wanted,
        isConfirming: false,
        dismiss: () => closeDialog(current),
    };
    current.dialog = dialog;
    // A stray click beside the card must not drop typed input.
    wireBackdropDismiss(root, () => {
        if (!dialog.editing) closeDialog(current);
    });
    for (const name of ROUTE_EVENTS) window.addEventListener(name, dialog.dismiss);
    paint(current);
    activateModal(root, {
        onClose: () => {
            if (dialog.editing) cancelEditing(current);
            else closeDialog(current);
        },
        initialFocus: body.querySelector<HTMLElement>("button") ?? close,
        returnFocus,
    });
}

function closeDialog(current: PlateSession): void {
    const dialog = current.dialog;
    if (!dialog) return;
    current.dialog = null;
    if (dialog.isConfirming) cancelDeleteConfirmation();
    for (const name of ROUTE_EVENTS) window.removeEventListener(name, dialog.dismiss);
    deactivateModal(dialog.root);
    dialog.root.remove();
}

function setStatus(dialog: PlateDialog, text: string, tone: "info" | "ok" = "info"): void {
    dialog.status.dataset.tone = tone;
    dialog.status.textContent = text;
}

function plateRow(current: PlateSession, plate: ListedVehicle): HTMLElement {
    const { reading } = plate;
    const row = el("li", "dashbase-plate-row");
    row.dataset.readingId = reading.id;
    row.dataset.sightings = plate.sightings.map((sighting) => sighting.reading.id).join(" ");
    const summary = el("div", "dashbase-plate-summary");
    // The region line below already names a city taken from the region.
    const face = plateBadge(
        reading.regionName && reading.city === reading.regionName ? { ...reading, city: null } : reading,
    );
    // The drawn plate is hidden from assistive technology.
    face.prepend(el("span", "dashbase-plate-sr", reading.number));

    const facts = el("div", "dashbase-plate-facts");
    const origin = regionValues(reading);
    if (origin) facts.append(origin);
    facts.append(confidenceValue(reading));
    if (reading.corrected) {
        const flag = el("span", "dashbase-plate-chip dashbase-plate-chip--corrected");
        flag.append(lucide(ICONS.check), ct("plateCorrected"));
        facts.append(flag);
    }
    const cameras = new Set(plate.sightings.map(({ assetId }) => cameraLabel(current, assetId)));
    for (const camera of cameras) {
        if (camera) facts.append(el("span", "dashbase-plate-chip dashbase-plate-chip--camera", camera));
    }

    const actions = el("div", "dashbase-plate-actions");
    const edit = iconAction(ctName("editPlate", reading.number), ICONS.pencil, () => startEditing(current, plate));
    edit.classList.add("dashbase-plate-edit");
    edit.setAttribute("aria-expanded", "false");
    actions.append(momentAction(current, plate.target), edit);

    summary.append(face, facts, actions);
    row.append(summary);
    return row;
}

function regionValues(reading: EditorPlateReading): HTMLElement | null {
    if (!reading.regionName) return null;
    const text = plateOrigin(reading.regionName, reading.parentRegion, plateCountryName(reading.country));
    return text ? el("p", "dashbase-plate-origin", text) : null;
}

function cameraLabel(current: PlateSession, assetId: string): string | null {
    if (sourceIds(current).length < 2) return null;
    return channelLabel(current.player?.cameraOf(assetId));
}

/** Read-only: the server sets the confidence when the owner saves a correction. */
function confidenceValue(reading: EditorPlateReading): HTMLElement {
    const isUncertain = !(reading.confidence >= PLATE_SURE_CONFIDENCE);
    const wrap = el("dl", `dashbase-plate-confidence${isUncertain ? " is-uncertain" : ""}`);
    const value = el("dd", "dashbase-plate-confidence-value", formatPercent(reading.confidence));
    value.id = `dashbase-plate-confidence-${reading.id}`;
    wrap.append(el("dt", "dashbase-plate-confidence-label", ct("plateConfidence")), value);
    if (isUncertain) {
        wrap.title = ct("plateUncertain");
        wrap.append(el("dd", "dashbase-plate-confidence-note", ct("plateUncertainShort")));
    }
    return wrap;
}

function momentAction(current: PlateSession, plate: ListedPlate): HTMLElement {
    const start = plateStartSec(plate.reading);
    if (start === null) return el("span", "dashbase-plate-moment", ct("plateNoTime"));
    const location = current.player?.locate(plate.assetId, plate.reading);
    if (!location) return el("span", "dashbase-plate-moment", formatTime(start));
    if (location.kind !== "located") return el("span", "dashbase-plate-moment", ct("plateOutsideCut"));

    const time = formatTime(location.contentSec);
    const jump = el("button", "dc-btn dc-btn--secondary dashbase-plate-jump");
    jump.type = "button";
    jump.title = ctName("jumpToPlate", time);
    jump.setAttribute("aria-label", `${jump.title}: ${plate.reading.number}`);
    jump.append(lucide(ICONS.play, true), el("span", "", time));
    jump.addEventListener("click", () => {
        const player = current.player;
        // The presented cut may have changed while the dialog was open.
        const now = player?.locate(plate.assetId, plate.reading);
        if (!player || now?.kind !== "located") {
            paint(current);
            return;
        }
        closeDialog(current);
        void player.show(now);
    });
    return jump;
}

function rowFor(dialog: PlateDialog, readingId: string): HTMLElement | null {
    return dialog.body.querySelector<HTMLElement>(`[data-sightings~="${CSS.escape(readingId)}"]`);
}

function editButtonFor(dialog: PlateDialog, readingId: string): HTMLElement | null {
    return rowFor(dialog, readingId)?.querySelector<HTMLElement>(".dashbase-plate-edit") ?? null;
}

function startEditing(current: PlateSession, plate: ListedVehicle): void {
    const dialog = current.dialog;
    if (!dialog || current.isSaving) return;
    dialog.wanted = null;
    if (dialog.editing) paint(current);
    const { reading } = plate;
    const row = rowFor(dialog, reading.id);
    if (!row) return;
    dialog.editing = reading.id;
    setStatus(dialog, "");
    row.classList.add("is-editing");
    const edit = row.querySelector<HTMLButtonElement>(".dashbase-plate-edit");
    if (edit) {
        edit.setAttribute("aria-expanded", "true");
        edit.disabled = true;
    }

    const alsoReadingIds = otherRecordingIds(plate);
    const patch = (body: object, done: string): Promise<void> =>
        save(current, done, async () => {
            const payload = alsoReadingIds.length > 0 ? { ...body, alsoReadingIds } : body;
            await api(platesPath(plate.lead.assetId, reading.id), { method: "PATCH", body: JSON.stringify(payload) });
            return reading.id;
        });
    const form = plateForm(current, reading.id, reading, ct("savePlate"), (fields) => patch(fields, ct("saved")));
    const secondary = el("div", "dashbase-plate-form-secondary");
    const remove = button(ct("remove"), (self) => void removePlate(current, plate.lead.assetId, reading, self));
    remove.className = "dc-btn dc-btn--ghost dashbase-plate-delete";
    remove.prepend(lucide(ICONS.trash));
    secondary.append(remove);
    if (reading.restorable) {
        const restore = button(ct("restorePlate"), () => void patch({ corrected: false }, ct("plateRestored")));
        restore.className = "dc-btn dc-btn--ghost dashbase-plate-restore";
        restore.prepend(lucide(ICONS.restore));
        secondary.append(restore);
    }
    form.actions.prepend(secondary);
    row.append(form.form);
    revealForm(form);
}

function startAdding(current: PlateSession): void {
    const dialog = current.dialog;
    if (!dialog || current.isSaving || current.phase !== "ready") return;
    dialog.wanted = null;
    paint(current);
    dialog.editing = ADD_KEY;
    setStatus(dialog, "");
    paintChrome(current);
    if (plateCount(current) === 0) dialog.body.replaceChildren();

    // Fixed when the form opens, so the stated moment is the one that gets saved.
    const placement = currentPlacement(current);
    const form = plateForm(current, ADD_KEY, { number: "", country: "", city: "" }, ct("addPlate"), (fields) =>
        save(current, ct("saved"), async () => {
            const created = await api<{ reading?: { id?: string } }>(platesPath(placement.assetId), {
                method: "POST",
                body: JSON.stringify({ ...fields, ...placement.body }),
            });
            return created.reading?.id ?? null;
        }),
    );
    form.form.classList.add("dashbase-plate-form--add");
    const head = el("div", "dashbase-plate-form-head");
    head.append(el("h3", "dashbase-plate-form-title", ct("addPlate")));
    if (placement.shownAtSec !== null) {
        const camera = cameraLabel(current, placement.assetId);
        const time = formatTime(placement.shownAtSec);
        head.append(el("p", "dashbase-plate-form-note", ctName("plateAddedAt", camera ? `${time} (${camera})` : time)));
    }
    form.form.prepend(head);
    dialog.body.prepend(form.form);
    dialog.body.scrollTop = 0;
    revealForm(form);
}

function cancelEditing(current: PlateSession): void {
    const dialog = current.dialog;
    if (!dialog || current.isSaving) return;
    const key = dialog.editing;
    setStatus(dialog, "");
    paint(current);
    if (key === ADD_KEY) focusInDialog(dialog, dialog.add.hidden ? null : dialog.add);
    else if (key) focusInDialog(dialog, editButtonFor(dialog, key));
}

function revealForm(form: PlateForm): void {
    form.first.focus({ preventScroll: true });
    (form.form.closest(".dashbase-plate-row") ?? form.form).scrollIntoView({ block: "nearest" });
}

function plateForm(
    current: PlateSession,
    key: string,
    values: PlateFields,
    submitLabel: string,
    onSubmit: (fields: PlateFields) => Promise<void>,
): PlateForm {
    const form = el("form", "dashbase-plate-form");
    form.noValidate = true;
    const grid = el("div", "dashbase-plate-form-grid");
    const number = textInput(`dashbase-plate-number-${key}`, values.number);
    number.autocapitalize = "characters";
    number.spellcheck = false;
    number.required = true;
    const country = textInput(`dashbase-plate-country-${key}`, values.country ?? "");
    country.placeholder = ct("plateCountryHint");
    country.maxLength = 8;
    country.autocapitalize = "characters";
    country.spellcheck = false;
    const city = textInput(`dashbase-plate-city-${key}`, values.city ?? "");

    const countryName = el("span", "dashbase-plate-field-note");
    countryName.id = `${country.id}-name`;
    country.setAttribute("aria-describedby", countryName.id);
    const syncCountry = (): void => {
        const code = country.value.trim().toUpperCase();
        const name = /^[A-Z]{2}$/.test(code) ? plateCountryName(code) : "";
        countryName.textContent = name === code ? "" : name;
    };
    country.addEventListener("input", syncCountry);
    syncCountry();

    const countryField = labeled(ct("plateCountry"), country);
    countryField.append(countryName);
    grid.append(labeled(ct("plateNumber"), number), countryField, labeled(ct("plateCity"), city));

    const error = el("p", "dashbase-plate-form-error");
    error.id = `dashbase-plate-error-${key}`;
    error.setAttribute("role", "alert");
    error.hidden = true;
    number.addEventListener("input", () => {
        number.removeAttribute("aria-invalid");
        number.removeAttribute("aria-describedby");
        error.hidden = true;
    });

    const actions = el("div", "dashbase-plate-form-actions");
    const cancel = button(ct("cancelPlateEdit"), () => cancelEditing(current));
    cancel.classList.add("dashbase-plate-cancel");
    const submit = el("button", "dc-btn dc-btn--primary", submitLabel);
    submit.type = "submit";
    actions.append(cancel, submit);
    form.append(grid, error, actions);

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (current.isSaving) return;
        const nextNumber = number.value.trim();
        if (!nextNumber) {
            error.textContent = ct("plateNumberRequired");
            error.hidden = false;
            number.setAttribute("aria-invalid", "true");
            number.setAttribute("aria-describedby", error.id);
            number.focus();
            return;
        }
        void onSubmit({
            number: nextNumber,
            country: country.value.trim() ? country.value.trim().toUpperCase() : null,
            city: city.value.trim() ? city.value.trim() : null,
        });
    });
    return { form, first: number, actions };
}

function textInput(id: string, value: string): HTMLInputElement {
    const input = el("input", "");
    input.id = id;
    input.type = "text";
    input.autocomplete = "off";
    input.value = value;
    return input;
}

function labeled(labelText: string, control: HTMLElement): HTMLElement {
    const wrap = el("div", "dashbase-plate-field");
    const label = el("label", "dashbase-plate-field-label", labelText);
    label.htmlFor = control.id;
    wrap.append(label, control);
    return wrap;
}

function setBusy(current: PlateSession, dialog: PlateDialog, isBusy: boolean): void {
    current.isSaving = isBusy;
    dialog.body.setAttribute("aria-busy", String(isBusy));
    for (const control of dialog.body.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) {
        if (control.matches(".is-editing .dashbase-plate-edit")) continue;
        control.disabled = isBusy;
    }
    paintChrome(current);
}

async function save(current: PlateSession, done: string, work: () => Promise<string | null>): Promise<void> {
    const dialog = current.dialog;
    if (session !== current || !dialog || current.isSaving) return;
    const focused = document.activeElement;
    const error = dialog.body.querySelector<HTMLElement>(".dashbase-plate-form-error");
    if (error) error.hidden = true;
    setBusy(current, dialog, true);
    setStatus(dialog, ct("saving"));

    let savedId: string | null;
    try {
        savedId = await work();
    } catch {
        if (session !== current) return;
        setBusy(current, dialog, false);
        if (current.dialog !== dialog) return;
        setStatus(dialog, "");
        if (error) {
            error.textContent = ct("plateSaveFailed");
            error.hidden = false;
        }
        focusInDialog(dialog, focused instanceof HTMLElement && dialog.body.contains(focused) ? focused : null);
        return;
    }
    if (session !== current) return;
    refreshEditorPlateHover();
    await refreshSources(current);
    if (session !== current) return;
    current.isSaving = false;
    paint(current);
    const live = current.dialog;
    if (!live) return;
    setStatus(live, done, "ok");
    const row = savedId ? rowFor(live, savedId) : null;
    row?.classList.add("is-saved");
    row?.scrollIntoView({ block: "nearest" });
    focusInDialog(live, savedId ? editButtonFor(live, savedId) : null);
}

/** A hand-added plate belongs to the camera and moment on screen. */
function currentPlacement(current: PlateSession): Placement {
    const playhead = current.player?.playhead() ?? null;
    const assetId = playhead?.assetId ?? current.assetId;
    const source = current.sources.find((row) => row.assetId === assetId);
    const video = playhead?.video ?? activePlayer();
    const frameW = source?.width && source.width > 0 ? source.width : video.videoWidth || 640;
    const frameH = source?.height && source.height > 0 ? source.height : video.videoHeight || 360;
    const boxW = Math.max(40, frameW * 0.28);
    const boxH = Math.max(16, frameH * 0.12);
    const shift = ((source?.readings.length ?? 0) % 3) * boxW * 0.3;
    const start = playhead?.fileSec ?? (Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0);
    const duration =
        playhead?.durationSec ?? (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : start + 3);
    return {
        assetId,
        shownAtSec: playhead?.contentSec ?? null,
        body: {
            startSec: start,
            endSec: Math.max(start, Math.min(duration, start + 3)),
            box: {
                x: Math.max(0, Math.min(frameW - boxW, (frameW - boxW) / 2 + shift - boxW * 0.3)),
                y: Math.max(0, Math.min(frameH - boxH, frameH * 0.62)),
                w: boxW,
                h: boxH,
            },
        },
    };
}

function isReading(value: EditorPlateReading): boolean {
    return Boolean(value && typeof value.id === "string" && typeof value.number === "string" && value.box);
}
