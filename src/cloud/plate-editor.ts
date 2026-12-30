import { activePlayer } from "../ui/dom.js";
import { api } from "./api.js";
import { ct } from "./copy.js";
import { refreshEditorPlateHover } from "./plate-hover-editor.js";
import "./plate-editor.css";

interface EditorPlateReading {
    id: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number;
    endSec: number;
    box: { x: number; y: number; w: number; h: number };
    corrected: boolean;
    restorable?: boolean;
}

interface PlateListResponse {
    width?: number | null;
    height?: number | null;
    readings?: EditorPlateReading[];
}

interface PlateFields {
    number: string;
    country: string | null;
    city: string | null;
}

let paintToken = 0;
let currentId: string | null = null;

export function hideEditorPlateReadings(): void {
    paintToken += 1;
    currentId = null;
    document.getElementById("dashbase-plate-editor")?.remove();
    document.getElementById("dashbase-plate-editor-host")?.remove();
}

/** Lets the owner correct stored readings or add a missing plate by hand. */
export async function showEditorPlateReadings(assetId: string): Promise<void> {
    const token = ++paintToken;
    currentId = assetId;
    const host = ensureHost();
    host.replaceChildren();
    const section = document.createElement("section");
    section.id = "dashbase-plate-editor";
    section.className = "dashbase-library-detail-section dashbase-plate-editor";
    section.setAttribute("aria-labelledby", "dashbase-plate-editor-title");
    host.append(section);

    const title = document.createElement("h2");
    title.id = "dashbase-plate-editor-title";
    title.textContent = ct("editorPlates");
    const hint = document.createElement("p");
    hint.className = "dashbase-plate-editor-hint";
    hint.textContent = ct("editorPlatesHint");
    const status = document.createElement("p");
    status.className = "dashbase-plate-editor-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.hidden = true;
    section.append(title, hint, status);

    let listed: PlateListResponse;
    try {
        listed = await api<PlateListResponse>(`/api/assets/${encodeURIComponent(assetId)}/plates`);
    } catch {
        if (token !== paintToken) return;
        status.hidden = false;
        status.textContent = ct("error");
        return;
    }
    if (token !== paintToken || currentId !== assetId) return;

    const readings = Array.isArray(listed.readings) ? listed.readings.filter(isReading) : [];
    if (readings.length === 0) {
        const empty = document.createElement("p");
        empty.className = "dashbase-plate-editor-empty";
        empty.textContent = ct("emptyEditorPlates");
        section.append(empty);
    }
    for (const reading of readings) {
        section.append(readingCard(assetId, reading, status, token));
    }
    section.append(addCard(assetId, listed, readings.length, status, token));
}

/** Own container, so clearing it keeps the recording details above it in the library rail. */
function ensureHost(): HTMLElement {
    const parent =
        document.querySelector<HTMLElement>("#dashbase-library-detail .dashbase-library-detail-scroll") ??
        document.getElementById("sidebar");
    let host = document.getElementById("dashbase-plate-editor-host");
    if (!host) {
        host = document.createElement("div");
        host.id = "dashbase-plate-editor-host";
        host.className = "dashbase-plate-editor-host";
    }
    if (host.parentElement !== parent) parent?.append(host);
    return host;
}

function readingCard(assetId: string, reading: EditorPlateReading, status: HTMLElement, token: number): HTMLElement {
    const card = document.createElement("form");
    card.className = "dashbase-plate-card";
    card.dataset.readingId = reading.id;
    const head = document.createElement("div");
    head.className = "dashbase-plate-card-head";
    const name = document.createElement("p");
    name.className = "dashbase-plate-card-title";
    name.textContent = reading.number;
    head.append(name);
    if (reading.corrected) {
        const flag = document.createElement("span");
        flag.className = "dashbase-plate-card-flag";
        flag.textContent = ct("plateCorrected");
        head.append(flag);
    }
    const fields = plateFields(reading.id, reading);
    fields.grid.append(confidenceValue(reading));
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "dc-btn dc-btn--primary";
    save.textContent = ct("savePlate");
    card.append(head, fields.grid, save);
    if (reading.restorable) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "dc-btn dc-btn--secondary";
        restore.textContent = ct("restorePlate");
        restore.addEventListener("click", () => {
            void submit(assetId, status, token, async () => {
                await api(`/api/assets/${encodeURIComponent(assetId)}/plates/${encodeURIComponent(reading.id)}`, {
                    method: "PATCH",
                    body: JSON.stringify({ corrected: false }),
                });
            });
        });
        card.append(restore);
    }
    card.addEventListener("submit", (event) => {
        event.preventDefault();
        const patch = fields.read();
        if (!patch) {
            status.hidden = false;
            status.textContent = ct("plateNumberRequired");
            return;
        }
        void submit(assetId, status, token, async () => {
            await api(`/api/assets/${encodeURIComponent(assetId)}/plates/${encodeURIComponent(reading.id)}`, {
                method: "PATCH",
                body: JSON.stringify(patch),
            });
        });
    });
    return card;
}

function addCard(
    assetId: string,
    listed: PlateListResponse,
    existingCount: number,
    status: HTMLElement,
    token: number,
): HTMLElement {
    const card = document.createElement("form");
    card.className = "dashbase-plate-card dashbase-plate-card--add";
    const name = document.createElement("p");
    name.className = "dashbase-plate-card-title";
    name.textContent = ct("addPlate");
    const fields = plateFields("new", { number: "", country: "", city: "" });
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "dc-btn dc-btn--secondary";
    save.textContent = ct("addPlate");
    card.append(name, fields.grid, save);
    card.addEventListener("submit", (event) => {
        event.preventDefault();
        const patch = fields.read();
        if (!patch) {
            status.hidden = false;
            status.textContent = ct("plateNumberRequired");
            return;
        }
        const placement = currentPlacement(listed, existingCount);
        void submit(assetId, status, token, async () => {
            await api(`/api/assets/${encodeURIComponent(assetId)}/plates`, {
                method: "POST",
                body: JSON.stringify({ ...patch, ...placement }),
            });
        });
    });
    return card;
}

function plateFields(key: string, values: PlateFields): { grid: HTMLElement; read: () => PlateFields | null } {
    const grid = document.createElement("div");
    grid.className = "dashbase-plate-card-grid";
    const number = textInput(`dashbase-plate-number-${key}`, ct("plateNumber"), values.number);
    const country = textInput(`dashbase-plate-country-${key}`, ct("plateCountry"), values.country ?? "");
    country.placeholder = ct("plateCountryHint");
    country.maxLength = 8;
    const city = textInput(`dashbase-plate-city-${key}`, ct("plateCity"), values.city ?? "");
    grid.append(
        labeled(ct("plateNumber"), number),
        labeled(ct("plateCountry"), country),
        labeled(ct("plateCity"), city),
    );
    return {
        grid,
        read: () => {
            const nextNumber = number.value.trim();
            if (!nextNumber) return null;
            return {
                number: nextNumber,
                country: country.value.trim() ? country.value.trim().toUpperCase() : null,
                city: city.value.trim() ? city.value.trim() : null,
            };
        },
    };
}

/** Read-only: the server sets the confidence when the owner saves a correction. */
function confidenceValue(reading: EditorPlateReading): HTMLElement {
    const wrap = document.createElement("dl");
    wrap.className = "dashbase-library-detail-field dashbase-plate-confidence";
    const label = document.createElement("dt");
    label.className = "dashbase-library-detail-label";
    label.textContent = ct("plateConfidence");
    const value = document.createElement("dd");
    value.id = `dashbase-plate-confidence-${reading.id}`;
    value.className = "dashbase-plate-confidence-value";
    value.textContent = String(Math.round(reading.confidence * 100));
    wrap.append(label, value);
    return wrap;
}

function textInput(id: string, label: string, value: string): HTMLInputElement {
    const input = document.createElement("input");
    input.id = id;
    input.type = "text";
    input.autocomplete = "off";
    input.value = value;
    input.setAttribute("aria-label", label);
    return input;
}

function labeled(labelText: string, control: HTMLElement): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "dashbase-library-detail-field";
    const label = document.createElement("label");
    label.className = "dashbase-library-detail-label";
    label.htmlFor = control.id;
    label.textContent = labelText;
    wrap.append(label, control);
    return wrap;
}

async function submit(assetId: string, status: HTMLElement, token: number, work: () => Promise<void>): Promise<void> {
    if (token !== paintToken || currentId !== assetId) return;
    status.hidden = false;
    status.textContent = ct("saving");
    try {
        await work();
        if (token !== paintToken || currentId !== assetId) return;
        refreshEditorPlateHover();
        await showEditorPlateReadings(assetId);
        const live = document.querySelector<HTMLElement>("#dashbase-plate-editor .dashbase-plate-editor-status");
        if (live) {
            live.hidden = false;
            live.textContent = ct("saved");
        }
    } catch {
        if (token !== paintToken || currentId !== assetId) return;
        status.hidden = false;
        status.textContent = ct("error");
    }
}

function currentPlacement(
    listed: PlateListResponse,
    existingCount: number,
): { startSec: number; endSec: number; box: { x: number; y: number; w: number; h: number } } {
    let video: HTMLVideoElement | null = null;
    try {
        video = activePlayer();
    } catch {
        video = document.querySelector("#player");
    }
    const frameW = listed.width && listed.width > 0 ? listed.width : video?.videoWidth || 640;
    const frameH = listed.height && listed.height > 0 ? listed.height : video?.videoHeight || 360;
    const boxW = Math.max(40, frameW * 0.28);
    const boxH = Math.max(16, frameH * 0.12);
    const shift = (existingCount % 3) * boxW * 0.3;
    const start = video && Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
    const duration = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : start + 3;
    return {
        startSec: start,
        endSec: Math.min(duration, start + 3),
        box: {
            x: Math.max(0, Math.min(frameW - boxW, (frameW - boxW) / 2 + shift - boxW * 0.3)),
            y: Math.max(0, Math.min(frameH - boxH, frameH * 0.62)),
            w: boxW,
            h: boxH,
        },
    };
}

function isReading(value: EditorPlateReading): boolean {
    return Boolean(value && typeof value.id === "string" && typeof value.number === "string" && value.box);
}
