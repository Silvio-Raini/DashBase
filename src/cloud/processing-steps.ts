// Per-step processing state of uploaded recordings, as `GET /api/processing` reports it.

import { api } from "./api.js";
import { ct, ctName } from "./copy.js";
import { el, ICONS, lucide, setText } from "./elements.js";

type ProcessingStep = "probe" | "poster" | "gps" | "playback" | "plates" | "distance" | "analysis";
type StepState = "waiting" | "running" | "retrying" | "done" | "skipped" | "failed";

interface StepView {
    step: ProcessingStep;
    state: StepState;
    /** Null unless the step is done and the server measured it. */
    durationMs: number | null;
}

export interface ProcessingAsset {
    id: string;
    filename: string;
    byteSize: number;
    status: "uploading" | "processing" | "ready" | "failed";
    channel: string | null;
    group: string;
    waitingFor: "cameras" | "upload" | null;
    steps: StepView[];
}

/** Fired on window when recordings leave processing. */
export const PROCESSING_SETTLED_EVENT = "dashbase:processing-settled";
/** Fired on window with an asset id in `detail` when processing starts outside the upload queue. */
export const PROCESSING_STARTED_EVENT = "dashbase:processing-started";

const STEP_LABELS = {
    probe: "processingStepProbe",
    poster: "processingStepPoster",
    gps: "processingStepGps",
    playback: "processingStepPlayback",
    plates: "processingStepPlates",
    distance: "processingStepDistance",
    analysis: "processingStepAnalysis",
} as const;

const STATE_LABELS = {
    waiting: "processingStateWaiting",
    running: "processingStateRunning",
    retrying: "processingStateRetrying",
    done: "processingStateDone",
    skipped: "processingStateSkipped",
    failed: "processingStateFailed",
} as const;

const STATE_ICONS: Record<StepState, readonly string[]> = {
    waiting: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20"],
    running: ["M21 12a9 9 0 1 1-6.22-8.56"],
    retrying: ICONS.restore,
    done: ICONS.check,
    skipped: ["M5 12h14"],
    failed: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20", "M12 8v4", "M12 16h.01"],
};

/** Matches the server's cap on requested ids. */
const MAX_IDS = 100;

function isStep(value: unknown): value is ProcessingStep {
    return typeof value === "string" && Object.hasOwn(STEP_LABELS, value);
}

function isState(value: unknown): value is StepState {
    return typeof value === "string" && Object.hasOwn(STATE_LABELS, value);
}

function isSettled(state: StepState): boolean {
    return state === "done" || state === "skipped" || state === "failed";
}

function readAsset(value: unknown): ProcessingAsset | null {
    if (!value || typeof value !== "object") return null;
    const row = value as Record<string, unknown>;
    const { id, filename, status } = row;
    if (typeof id !== "string" || typeof filename !== "string") return null;
    if (status !== "uploading" && status !== "processing" && status !== "ready" && status !== "failed") return null;
    const steps: StepView[] = [];
    for (const entry of Array.isArray(row.steps) ? (row.steps as unknown[]) : []) {
        const { step, state, durationMs } = (entry ?? {}) as { step?: unknown; state?: unknown; durationMs?: unknown };
        if (!isStep(step) || !isState(state)) continue;
        const hasDuration = state === "done" && typeof durationMs === "number" && Number.isFinite(durationMs);
        steps.push({ step, state, durationMs: hasDuration && durationMs >= 0 ? Math.round(durationMs) : null });
    }
    return {
        id,
        filename,
        byteSize: typeof row.byteSize === "number" ? row.byteSize : 0,
        status,
        channel: typeof row.channel === "string" ? row.channel : null,
        group: typeof row.group === "string" ? row.group : id,
        waitingFor: row.waitingFor === "cameras" || row.waitingFor === "upload" ? row.waitingFor : null,
        steps,
    };
}

/** Every recording in processing plus the requested finished ones. */
export async function fetchProcessing(ids: readonly string[]): Promise<ProcessingAsset[]> {
    const query = ids.length > 0 ? `?ids=${ids.slice(0, MAX_IDS).map(encodeURIComponent).join(",")}` : "";
    const body = await api<{ assets?: unknown }>(`/api/processing${query}`);
    if (!Array.isArray(body.assets)) return [];
    return (body.assets as unknown[]).map(readAsset).filter((asset): asset is ProcessingAsset => asset != null);
}

/** Whether `fetchProcessing` asked for the id at this position. */
export function isRequested(index: number): boolean {
    return index < MAX_IDS;
}

export function processingProgress(asset: ProcessingAsset): number {
    if (asset.status !== "processing") return 1;
    if (asset.steps.length === 0) return 0;
    return asset.steps.filter(({ state }) => isSettled(state)).length / asset.steps.length;
}

export function hasStarted(asset: ProcessingAsset): boolean {
    return asset.steps.some(({ state }) => state !== "waiting");
}

export function isBusy(asset: ProcessingAsset): boolean {
    return asset.steps.some(({ state }) => state === "running" || state === "retrying");
}

export function hasFailedStep(asset: ProcessingAsset): boolean {
    return asset.steps.some(({ state }) => state === "failed");
}

/** "Failed: GPS track, Plates" for a finished recording, or null when nothing failed. */
export function failedStepsLabel(steps: readonly unknown[] | undefined): string | null {
    const names = (steps ?? []).filter(isStep).map((step) => ct(STEP_LABELS[step]));
    return names.length > 0 ? ctName("processingFailedSteps", names.join(", ")) : null;
}

function stateLabel({ step, state, durationMs }: StepView): string {
    if (step === "gps" && state === "skipped") return ct("processingStateNoGps");
    if (durationMs != null) return ctName("processingStateDoneIn", String(durationMs));
    return ct(STATE_LABELS[state]);
}

/**
 * Fills `list` with the steps of `asset`. A step whose state holds keeps its
 * icon, because a new one would start the spinner's animation over.
 */
export function updateProcessingSteps(list: HTMLElement, asset: ProcessingAsset): void {
    list.setAttribute("aria-label", ctName("processingStepsLabel", asset.filename));
    asset.steps.forEach((view, index) => {
        const current = list.children[index];
        let item: HTMLElement;
        if (current instanceof HTMLElement && current.dataset.step === view.step) {
            item = current;
            if (item.dataset.state !== view.state) item.firstElementChild?.replaceWith(lucide(STATE_ICONS[view.state]));
        } else {
            item = el("li", "dashbase-processing-step");
            item.dataset.step = view.step;
            item.append(
                lucide(STATE_ICONS[view.state]),
                el("span", "dashbase-processing-step-name"),
                el("span", "dashbase-processing-step-state"),
            );
            if (current) current.replaceWith(item);
            else list.append(item);
        }
        item.dataset.state = view.state;
        const [, name, state] = item.children;
        if (name instanceof HTMLElement) setText(name, ct(STEP_LABELS[view.step]));
        if (state instanceof HTMLElement) setText(state, stateLabel(view));
    });
    while (list.children.length > asset.steps.length) list.lastElementChild?.remove();
}
