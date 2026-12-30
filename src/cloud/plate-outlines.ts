import { dom } from "../ui/dom.js";
import { subscribeExportState } from "../ui/export-state.js";
import { pausePlayback } from "../ui/playback-pause.js";
import { state } from "../ui/state.js";
import { ct } from "./copy.js";
import { closePlateMenu, isPlateMenuOpen, openPlateMenu } from "./plate-context-menu.js";
import {
    type ContainGeometry,
    hasPlateLocation,
    hitPlateOutline,
    type PlateBox,
    type PlaybackPlateReading,
    readingsAtTime,
    tileBoxFromFrame,
} from "./plate-hit.js";
import { hidePlateCallouts, type PlateHoverSource } from "./plate-hover.js";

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
    /** What the context menu of an outlined plate offers; null offers no menu. */
    actions?: (reading: PlaybackPlateReading) => PlateOutlineActions | null;
}

export interface PlateOutlineActions {
    edit: () => void;
    remove: () => void;
}

interface OutlineLayer extends PlateOutlineTile {
    layer: HTMLElement;
    drawn: string;
    /** Reading whose context menu is open. */
    marked: string | null;
}

interface Press {
    entry: OutlineLayer;
    pointerId: number;
    x: number;
    y: number;
    target: MenuTarget;
    timer: number;
    isOpened: boolean;
}

const SOURCE_EVENTS = ["loadstart", "loadedmetadata", "emptied"];
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;
/** How long after a release its click may still arrive. */
const CLICK_GRACE_MS = 400;
const TILE_CONTROLS = "button, a, input, select";

/** Kept for the page session, so a reload of the readings leaves the choice alone. */
let isOn = false;
let wired = false;
let layers: OutlineLayer[] = [];
let frame = 0;
let press: Press | null = null;
/** The gesture under way belongs to the menu, so its click must not reach the player. */
let ownsGesture = false;
let releaseTimer = 0;
let isPrimaryDown = false;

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
        const bound: OutlineLayer = { ...entry, layer, drawn: "", marked: null };
        if (entry.actions) cleanups.push(bindMenuGestures(bound));
        return bound;
    });
    if (tiles.some((entry) => entry.actions)) cleanups.push(bindGestureTracking());
    sync();

    return () => {
        isBound = false;
        closePlateMenu();
        endPress();
        releaseGesture();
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
    for (const entry of layers) entry.tile.classList.toggle("has-plate-menu", shouldDraw && Boolean(entry.actions));
    if (shouldDraw) {
        draw();
        if (!frame) frame = requestAnimationFrame(tick);
        return;
    }
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    endPress();
    closePlateMenu();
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
        const boxes: string[][] = [];
        let marked = -1;
        for (const reading of readingsAtTime(readings, entry.time())) {
            const box = hasPlateLocation(reading) ? tileBoxFromFrame(geometry, reading.box) : null;
            if (!box) continue;
            if (entry.marked !== null && reading.id === entry.marked) marked = boxes.length;
            boxes.push([box.x, box.y, box.w, box.h].map((value) => `${value.toFixed(1)}px`));
        }
        const key = boxes.length > 0 ? `${boxes.join(";")}|${marked}` : "";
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
            const outline = layer.children[index] as HTMLElement;
            outline.classList.toggle("is-marked", index === marked);
            const style = outline.style;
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

/** True while the context menu, or the gesture that opened or closed it, owns the pointer. */
export function plateMenuOwnsPointer(): boolean {
    return ownsGesture || isPlateMenuOpen();
}

interface MenuTarget {
    reading: PlaybackPlateReading;
    anchor: PlateBox;
}

function targetAt(entry: OutlineLayer, x: number, y: number, isTouch: boolean): MenuTarget | null {
    if (!isOn || state.exportModeOpen || !entry.isShown()) return null;
    const { readings } = entry.source();
    if (readings.length === 0) return null;
    const rect = entry.tile.getBoundingClientRect();
    const left = rect.left + entry.tile.clientLeft;
    const top = rect.top + entry.tile.clientTop;
    const geometry = entry.geometry();
    const reading = hitPlateOutline(readings, entry.time(), geometry, { x: x - left, y: y - top }, isTouch);
    if (!reading || !entry.actions?.(reading)) return null;
    const box = tileBoxFromFrame(geometry, reading.box);
    return { reading, anchor: box ? { ...box, x: box.x + left, y: box.y + top } : { x, y, w: 0, h: 0 } };
}

function openMenu(entry: OutlineLayer, { reading, anchor }: MenuTarget): boolean {
    const actions = entry.actions?.(reading);
    if (!actions) return false;
    // The plate stays in view while its menu is open.
    pausePlayback();
    hidePlateCallouts(document);
    openPlateMenu({
        number: reading.number,
        anchor,
        returnFocus: dom.playerBar.play,
        onEdit: actions.edit,
        onDelete: actions.remove,
        onClose: () => {
            entry.marked = null;
        },
    });
    entry.marked = reading.id ?? null;
    return true;
}

function bindMenuGestures(entry: OutlineLayer): () => void {
    const { tile } = entry;
    const isOnControl = (event: Event): boolean =>
        event.target instanceof Element && event.target.closest(TILE_CONTROLS) !== null;

    const onContextMenu = (event: MouseEvent): void => {
        if (isOnControl(event)) return;
        if (press) {
            // Android reports a long press this way, sometimes before the timer.
            event.preventDefault();
            openPressed();
            return;
        }
        const hit = targetAt(entry, event.clientX, event.clientY, false);
        if (!hit || !openMenu(entry, hit)) return;
        event.preventDefault();
        // Ctrl-click on a Mac opens the menu with the primary button still down.
        if (isPrimaryDown) ownsGesture = true;
    };

    // iOS Safari sends no contextmenu for a long press, so a timer stands in.
    const onDown = (event: PointerEvent): void => {
        if (event.pointerType === "mouse" || !event.isPrimary || ownsGesture || isOnControl(event)) return;
        // Fixed at touch-down: a moving plate may leave the finger before the timer ends.
        const target = targetAt(entry, event.clientX, event.clientY, true);
        if (!target) return;
        endPress();
        press = {
            entry,
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            target,
            timer: window.setTimeout(openPressed, LONG_PRESS_MS),
            isOpened: false,
        };
    };
    const onTouchEnd = (event: TouchEvent): void => {
        // Without this the release can click the menu item now under the finger.
        if (ownsGesture && event.cancelable) event.preventDefault();
    };

    tile.addEventListener("contextmenu", onContextMenu);
    tile.addEventListener("pointerdown", onDown);
    tile.addEventListener("touchend", onTouchEnd, { passive: false });
    return () => {
        tile.removeEventListener("contextmenu", onContextMenu);
        tile.removeEventListener("pointerdown", onDown);
        tile.removeEventListener("touchend", onTouchEnd);
        tile.classList.remove("has-plate-menu");
    };
}

function openPressed(): void {
    if (!press || press.isOpened) return;
    window.clearTimeout(press.timer);
    if (!openMenu(press.entry, press.target)) {
        endPress();
        return;
    }
    press.isOpened = true;
    ownsGesture = true;
}

function endPress(): void {
    if (press) window.clearTimeout(press.timer);
    press = null;
}

function releaseGesture(): void {
    window.clearTimeout(releaseTimer);
    releaseTimer = 0;
    ownsGesture = false;
    isPrimaryDown = false;
}

/** Follows gestures on the window: a zoomed tile hands its pointer to the grid. */
function bindGestureTracking(): () => void {
    const isOnTile = ({ target }: Event): boolean =>
        target instanceof Node && layers.some(({ tile }) => tile.contains(target));

    const onDown = (event: PointerEvent): void => {
        if (press && event.pointerId !== press.pointerId) {
            // A second finger starts a pinch.
            if (!press.isOpened) endPress();
            return;
        }
        endPress();
        releaseGesture();
        isPrimaryDown = event.button === 0 && isOnTile(event);
        // A press beside the open menu only closes it.
        if (isPlateMenuOpen() && event.button === 0 && isOnTile(event)) ownsGesture = true;
    };
    const onMove = (event: PointerEvent): void => {
        if (!press || press.isOpened || event.pointerId !== press.pointerId) return;
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP_PX) endPress();
    };
    const onUp = (event: PointerEvent): void => {
        isPrimaryDown = false;
        if (press && event.pointerId === press.pointerId) endPress();
        if (!ownsGesture) return;
        window.clearTimeout(releaseTimer);
        releaseTimer = window.setTimeout(releaseGesture, CLICK_GRACE_MS);
    };
    const onClick = (event: MouseEvent): void => {
        if (!ownsGesture) return;
        releaseGesture();
        event.preventDefault();
        event.stopPropagation();
    };

    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("click", onClick, true);
    return () => {
        window.removeEventListener("pointerdown", onDown, true);
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
        window.removeEventListener("click", onClick, true);
    };
}
