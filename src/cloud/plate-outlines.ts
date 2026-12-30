import { subscribeExportState } from "../ui/export-state.js";
import { state } from "../ui/state.js";
import { ct } from "./copy.js";
import { type ContainGeometry, hasPlateLocation, readingsAtTime, tileBoxFromFrame } from "./plate-hit.js";
import type { PlateHoverSource } from "./plate-hover.js";

export interface PlateOutlineTile {
    tile: HTMLElement;
    video: () => HTMLVideoElement;
    /** File time of the frame on screen. */
    time: () => number;
    load: () => Promise<unknown>;
    /** Readings of the recording this tile shows now, once `load` has settled. */
    source: () => PlateHoverSource;
    geometry: () => ContainGeometry;
    isShown: () => boolean;
}

interface OutlineLayer extends PlateOutlineTile {
    layer: HTMLElement;
    drawn: string;
}

const SOURCE_EVENTS = ["loadstart", "loadedmetadata", "emptied"];

/** Kept for the page session, so a reload of the readings leaves the choice alone. */
let isOn = false;
let wired = false;
let layers: OutlineLayer[] = [];
let frame = 0;

function toggleButton(): HTMLButtonElement | null {
    return document.getElementById("player-plate-outlines") as HTMLButtonElement | null;
}

/** Offers the plate outline toggle for these tiles once one of them has a located reading. */
export function bindPlateOutlines(tiles: readonly PlateOutlineTile[]): () => void {
    const button = toggleButton();
    if (!button) return () => {};
    wire(button);
    const label = ct("plateOutlines");
    button.title = label;
    button.setAttribute("aria-label", label);

    let isBound = true;
    const cleanups: Array<() => void> = [];
    layers = tiles.map((entry) => {
        const layer = document.createElement("div");
        layer.className = "plate-outlines";
        layer.setAttribute("aria-hidden", "true");
        // Right above the videos, so camera labels and handles stay on top.
        const videos = [...entry.tile.querySelectorAll("video")];
        videos.at(-1)?.after(layer);
        const refresh = (): void => {
            entry.load().then(
                () => {
                    if (isBound) sync();
                },
                () => {
                    // Playback stays usable when readings cannot be loaded.
                },
            );
        };
        for (const video of videos) {
            for (const name of SOURCE_EVENTS) {
                video.addEventListener(name, refresh);
                cleanups.push(() => video.removeEventListener(name, refresh));
            }
        }
        refresh();
        return { ...entry, layer, drawn: "" };
    });
    sync();

    return () => {
        isBound = false;
        for (const cleanup of cleanups) cleanup();
        for (const { layer } of layers) layer.remove();
        layers = [];
        sync();
    };
}

function wire(button: HTMLButtonElement): void {
    if (wired) return;
    wired = true;
    button.addEventListener("click", () => {
        isOn = !isOn;
        sync();
    });
    subscribeExportState(sync);
}

function sync(): void {
    const button = toggleButton();
    if (!button) return;
    // The export preview crops the picture and never saves these outlines.
    const isAvailable = !state.exportModeOpen && layers.some((entry) => entry.source().readings.some(hasPlateLocation));
    if (button.hidden === isAvailable) button.hidden = !isAvailable;
    button.setAttribute("aria-pressed", String(isOn));
    const shouldDraw = isOn && isAvailable;
    if (shouldDraw) {
        draw();
        if (!frame) frame = requestAnimationFrame(tick);
        return;
    }
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (const entry of layers) clear(entry);
}

// Zoom, pan, layout and playback time change through many paths; one check per
// frame keeps the outlines on the picture while they are shown.
function tick(): void {
    draw();
    frame = requestAnimationFrame(tick);
}

function draw(): void {
    for (const entry of layers) {
        const { readings } = entry.source();
        if (readings.length === 0 || !entry.isShown()) {
            clear(entry);
            continue;
        }
        const geometry = entry.geometry();
        const boxes = readingsAtTime(readings, entry.time())
            .filter(hasPlateLocation)
            .map((reading) => tileBoxFromFrame(geometry, reading.box))
            .filter((box) => box !== null)
            .map((box) => [box.x, box.y, box.w, box.h].map((value) => `${value.toFixed(1)}px`));
        const key = boxes.join(";");
        if (key === entry.drawn) continue;
        entry.drawn = key;
        const { layer } = entry;
        while (layer.childElementCount > boxes.length) layer.lastElementChild?.remove();
        while (layer.childElementCount < boxes.length) {
            const outline = document.createElement("div");
            outline.className = "plate-outline";
            layer.append(outline);
        }
        boxes.forEach(([left, top, width, height], index) => {
            const style = (layer.children[index] as HTMLElement).style;
            style.left = left!;
            style.top = top!;
            style.width = width!;
            style.height = height!;
        });
    }
}

function clear(entry: OutlineLayer): void {
    if (!entry.drawn) return;
    entry.drawn = "";
    entry.layer.replaceChildren();
}
