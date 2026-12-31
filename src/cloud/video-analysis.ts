// The "Video analysis" toggle of the player. Every analysis kind registers
// its overlay here; the toggle shows and hides them together. Plate outlines
// register here as well, so located plates still offer the control when no
// other analysis is available (plate-outlines.ts).

import { createLogger } from "../log.js";
import { subscribeExportState } from "../ui/export-state.js";
import { state } from "../ui/state.js";
import { type ContainGeometry, type PlateBox, tileBoxFromFrame } from "./plate-hit.js";
import { mountVideoLayer } from "./video-layers.js";
import "./video-analysis.css";

const log = createLogger("video-analysis");

/**
 * Color token of each analysis kind, defined in src/styles/tokens.css. A new
 * kind adds an entry here, a stacking rule in video-analysis.css, and calls
 * `addAnalysisOverlay` or `bindAnalysisBoxes`.
 */
const ANALYSIS_COLORS = {
    scene: "--analysis-vehicles",
    vehicles: "--analysis-vehicles",
    distance: "--analysis-vehicles",
    plates: "--plate-outline",
} as const;

export type AnalysisKind = keyof typeof ANALYSIS_COLORS;

/** An overlay with its own drawing and interaction. Plain boxes use `bindAnalysisBoxes`. */
export interface AnalysisOverlay {
    kind: AnalysisKind;
    /** Whether there is anything to show. The toggle appears once one overlay has. */
    hasContent: () => boolean;
    /** Called on every animation frame while the analysis is shown. */
    draw: () => void;
    hide: () => void;
}

/** Kept for the page session, so a reload of the data leaves the choice alone. */
let isOn = false;
let isShown = false;
let isWired = false;
let frame = 0;
const overlays = new Set<AnalysisOverlay>();
const listeners = new Set<() => void>();

function toggleButton(): HTMLButtonElement | null {
    return document.getElementById("player-video-analysis") as HTMLButtonElement | null;
}

export function isAnalysisShown(): boolean {
    return isShown;
}

/** Calls `listener` whenever the toggle is synced. */
export function subscribeAnalysis(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Adds an overlay to the toggle. Call `syncAnalysis` when its content arrives. */
export function addAnalysisOverlay(overlay: AnalysisOverlay): () => void {
    const button = toggleButton();
    if (!button) return () => {};
    if (!isWired) {
        isWired = true;
        button.addEventListener("click", () => {
            isOn = !isOn;
            syncAnalysis();
        });
        subscribeExportState(syncAnalysis);
    }
    overlays.add(overlay);
    syncAnalysis();
    return () => {
        overlays.delete(overlay);
        guard(overlay, overlay.hide);
        syncAnalysis();
    };
}

export function syncAnalysis(): void {
    const button = toggleButton();
    if (!button) return;
    // The export preview crops the picture; the export paints its own copy.
    const isAvailable = !state.exportModeOpen && [...overlays].some((overlay) => overlay.hasContent());
    if (button.hidden === isAvailable) button.hidden = !isAvailable;
    button.setAttribute("aria-pressed", String(isOn));
    isShown = isOn && isAvailable;
    for (const listener of listeners) listener();
    if (isShown) {
        draw();
        if (!frame) frame = requestAnimationFrame(tick);
        return;
    }
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (const overlay of overlays) guard(overlay, overlay.hide);
}

// Zoom, pan, layout and playback time change through many paths; one check per
// frame keeps the overlays on the picture while they are shown.
function tick(): void {
    draw();
    frame = requestAnimationFrame(tick);
}

function draw(): void {
    for (const overlay of overlays) guard(overlay, overlay.draw);
}

/** One failing overlay leaves the others and playback alone. */
function guard(overlay: AnalysisOverlay, run: () => void): void {
    try {
        run();
    } catch (err) {
        overlays.delete(overlay);
        log.warn("analysis overlay stopped", { kind: overlay.kind, err: err instanceof Error ? err.message : "error" });
    }
}

/**
 * A layer above the videos and analysis boxes of a tile, in the color of
 * `kind`. Unlike `createAnalysisLayer` it stays readable by screen readers.
 * Register its drawing with `addAnalysisOverlay`.
 */
export function createLayerAboveBoxes(tile: HTMLElement, kind: AnalysisKind, className: string): HTMLElement {
    const layer = document.createElement("div");
    layer.className = className;
    layer.style.setProperty("--analysis-color", `var(${ANALYSIS_COLORS[kind]})`);
    mountVideoLayer(tile, layer);
    return layer;
}

/** A layer right above the videos of a tile, in the color of `kind`. */
export function createAnalysisLayer(tile: HTMLElement, kind: AnalysisKind, className = ""): HTMLElement {
    const layer = document.createElement("div");
    layer.className = `analysis-layer ${className}`.trim();
    layer.dataset.analysis = kind;
    layer.setAttribute("aria-hidden", "true");
    layer.style.setProperty("--analysis-color", `var(${ANALYSIS_COLORS[kind]})`);
    mountVideoLayer(tile, layer);
    return layer;
}

/** Places one box element per entry, reusing the elements already there. */
export function placeAnalysisBoxes(layer: HTMLElement, boxes: readonly string[][], className = ""): void {
    while (layer.childElementCount > boxes.length) layer.lastElementChild?.remove();
    while (layer.childElementCount < boxes.length) {
        const box = document.createElement("div");
        box.className = `analysis-box ${className}`.trim();
        layer.append(box);
    }
    boxes.forEach(([left, top, width, height], index) => {
        const { style } = layer.children[index] as HTMLElement;
        style.left = left!;
        style.top = top!;
        style.width = width!;
        style.height = height!;
    });
}

export function cssBox({ x, y, w, h }: PlateBox): string[] {
    return [x, y, w, h].map((value) => `${value.toFixed(1)}px`);
}

export interface AnalysisTile {
    tile: HTMLElement;
    /** Boxes to outline now, in shares of the frame (0 to 1). */
    boxes: () => readonly PlateBox[];
    /** Geometry with a frame size of 1 by 1. */
    geometry: () => ContainGeometry;
}

/** Outlines the boxes of one analysis kind on these tiles. */
export function bindAnalysisBoxes(kind: AnalysisKind, tiles: readonly AnalysisTile[]): () => void {
    const layers = tiles.map((entry) => ({ ...entry, layer: createAnalysisLayer(entry.tile, kind), drawn: "" }));
    const paint = (entry: (typeof layers)[number], boxes: string[][]): void => {
        const key = boxes.join(";");
        if (key === entry.drawn) return;
        entry.drawn = key;
        placeAnalysisBoxes(entry.layer, boxes);
    };
    const remove = addAnalysisOverlay({
        kind,
        hasContent: () => true,
        draw: () => {
            for (const entry of layers) {
                const boxes = entry.boxes();
                if (boxes.length === 0) {
                    paint(entry, []);
                    continue;
                }
                const geometry = entry.geometry();
                paint(
                    entry,
                    boxes.flatMap((box) => {
                        const placed = tileBoxFromFrame(geometry, box);
                        return placed ? [cssBox(placed)] : [];
                    }),
                );
            }
        },
        hide: () => {
            for (const entry of layers) paint(entry, []);
        },
    });
    return () => {
        remove();
        for (const { layer } of layers) layer.remove();
    };
}
