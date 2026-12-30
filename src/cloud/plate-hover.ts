import { api } from "./api.js";
import { paintPlateCallout } from "./plate-callout.js";
import {
    framePixelCssSize,
    framePointFromContain,
    hitPlateReading,
    readingsAtTime,
    tapPadFramePx,
    type PlaybackPlateReading,
} from "./plate-hit.js";
import "./plate-hover.css";

export interface PlateHoverSource {
    width: number | null;
    height: number | null;
    readings: PlaybackPlateReading[];
}

export interface PlateHoverBind {
    surface: HTMLElement;
    video: HTMLVideoElement | (() => HTMLVideoElement);
    load: () => Promise<PlateHoverSource>;
    /** File time of the frame on screen, when known better than the clock. */
    time?: () => number;
    /** Extra mapping for editor zoom, flip, and tile letterboxing. */
    mapPointer?: (event: PointerEvent) => ReturnType<typeof framePointFromContain>;
    cssPerFramePx?: () => number;
    /** Native or custom control bars stay clickable. */
    ignoreBottomPx?: number;
    /** True while another control, such as a menu, owns the pointer. */
    isSuspended?: () => boolean;
}

const FINE_HOVER = "(hover: hover) and (pointer: fine)";

/** Hover with a fine pointer, or tap on a coarse pointer, shows the hit plate. */
export function bindPlateHover(bind: PlateHoverBind): () => void {
    const callout = document.createElement("div");
    callout.className = "plate-callout";
    callout.hidden = true;
    callout.setAttribute("role", "status");
    bind.surface.append(callout);

    let source: PlateHoverSource = { width: null, height: null, readings: [] };
    let sourceKey = "";
    let sourceLoaded = false;
    let pinned: PlaybackPlateReading | null = null;
    let suppressClick = false;
    let disposed = false;
    let loading = false;
    /** Touch taps also emit a compatibility mouse pointerup; ignore that echo. */
    let skipMouseUntil = 0;

    const videoOf = (): HTMLVideoElement => (typeof bind.video === "function" ? bind.video() : bind.video);

    const refreshSource = (): void => {
        const video = videoOf();
        const key = video.currentSrc || video.getAttribute("src") || "";
        if (loading || (sourceLoaded && key === sourceKey)) return;
        loading = true;
        void bind
            .load()
            .then((next) => {
                if (disposed) return;
                source = next;
                sourceKey = key;
                sourceLoaded = true;
            })
            .catch(() => {
                // Playback stays usable when readings cannot be loaded.
            })
            .finally(() => {
                loading = false;
            });
    };

    refreshSource();

    const hide = (): void => {
        pinned = null;
        callout.hidden = true;
        callout.replaceChildren();
    };

    const show = (reading: PlaybackPlateReading, event: PointerEvent): void => {
        paintPlateCallout(callout, reading);
        callout.hidden = false;
        placeCallout(bind.surface, callout, event);
    };

    const hitAt = (event: PointerEvent): PlaybackPlateReading | null => {
        refreshSource();
        if (bind.isSuspended?.()) return null;
        const video = videoOf();
        if (video.videoWidth <= 0 || source.readings.length === 0) return null;
        if (overControls(bind, video, event)) return null;
        const point = (bind.mapPointer ?? ((ev) => defaultMap(video, source, ev)))(event);
        if (!point) return null;
        const live = readingsAtTime(source.readings, bind.time?.() ?? video.currentTime);
        if (live.length === 0) return null;
        const css = (bind.cssPerFramePx ?? (() => defaultCss(video, source)))();
        return hitPlateReading(live, point, (reading) => tapPadFramePx(css, reading.box));
    };

    const onMove = (event: PointerEvent): void => {
        if (!fineHover() || event.pointerType !== "mouse") return;
        if (pinned) return;
        const hit = hitAt(event);
        if (!hit) {
            if (!callout.hidden) hide();
            return;
        }
        show(hit, event);
    };

    const onLeave = (event: PointerEvent): void => {
        if (event.pointerType !== "mouse" || pinned) return;
        hide();
    };

    // The release keeps propagating: the player's pinch tracking listens on the
    // document and would count a swallowed release as a finger still down.
    // Swallowing the following click keeps playback untouched.
    const onUp = (event: PointerEvent): void => {
        if (event.pointerType === "mouse" && (fineHover() || Date.now() < skipMouseUntil)) return;
        if (event.pointerType !== "mouse") skipMouseUntil = Date.now() + 700;
        if (bind.isSuspended?.()) {
            hide();
            return;
        }
        if (event.target instanceof Element && event.target.closest(".plate-callout")) {
            suppressClick = true;
            hide();
            event.preventDefault();
            return;
        }
        const hit = hitAt(event);
        if (!hit) {
            if (pinned || !callout.hidden) hide();
            return;
        }
        suppressClick = true;
        event.preventDefault();
        if (!callout.hidden && hit && (!pinned || sameReading(pinned, hit))) {
            hide();
            return;
        }
        pinned = hit;
        show(hit, event);
    };

    const onClick = (event: MouseEvent): void => {
        if (!suppressClick) return;
        suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
    };

    const onDocUp = (event: PointerEvent): void => {
        if (callout.hidden && !pinned) return;
        if (event.target instanceof Node && bind.surface.contains(event.target)) return;
        if (event.pointerType === "mouse" && (fineHover() || Date.now() < skipMouseUntil)) return;
        hide();
    };

    bind.surface.addEventListener("pointermove", onMove);
    bind.surface.addEventListener("pointerleave", onLeave);
    bind.surface.addEventListener("pointerup", onUp, true);
    bind.surface.addEventListener("click", onClick, true);
    document.addEventListener("pointerup", onDocUp, true);

    return () => {
        disposed = true;
        hide();
        callout.remove();
        bind.surface.removeEventListener("pointermove", onMove);
        bind.surface.removeEventListener("pointerleave", onLeave);
        bind.surface.removeEventListener("pointerup", onUp, true);
        bind.surface.removeEventListener("click", onClick, true);
        document.removeEventListener("pointerup", onDocUp, true);
    };
}

export function hidePlateCallouts(root: ParentNode): void {
    for (const callout of root.querySelectorAll<HTMLElement>(".plate-callout")) {
        callout.hidden = true;
        callout.replaceChildren();
    }
}

export async function loadPlateHover(path: string): Promise<PlateHoverSource> {
    const body = await api<{
        width?: number | null;
        height?: number | null;
        readings?: PlaybackPlateReading[];
    }>(path);
    return {
        width: body.width ?? null,
        height: body.height ?? null,
        readings: Array.isArray(body.readings) ? body.readings.filter(isReading) : [],
    };
}

function isReading(value: PlaybackPlateReading): boolean {
    return Boolean(value && typeof value.number === "string" && value.box && typeof value.startSec === "number");
}

function fineHover(): boolean {
    return window.matchMedia(FINE_HOVER).matches;
}

function defaultMap(video: HTMLVideoElement, source: PlateHoverSource, event: PointerEvent) {
    const box = video.getBoundingClientRect();
    const frameW = source.width && source.width > 0 ? source.width : video.videoWidth;
    const frameH = source.height && source.height > 0 ? source.height : video.videoHeight;
    return framePointFromContain({
        localX: event.clientX - box.left,
        localY: event.clientY - box.top,
        tileW: box.width,
        tileH: box.height,
        videoW: video.videoWidth,
        videoH: video.videoHeight,
        frameW,
        frameH,
    });
}

function defaultCss(video: HTMLVideoElement, source: PlateHoverSource): number {
    const box = video.getBoundingClientRect();
    const frameW = source.width && source.width > 0 ? source.width : video.videoWidth;
    const frameH = source.height && source.height > 0 ? source.height : video.videoHeight;
    return framePixelCssSize({
        tileW: box.width,
        tileH: box.height,
        videoW: video.videoWidth,
        videoH: video.videoHeight,
        frameW,
        frameH,
    });
}

function overControls(bind: PlateHoverBind, video: HTMLVideoElement, event: PointerEvent): boolean {
    const ignore = bind.ignoreBottomPx ?? 0;
    if (ignore <= 0) return false;
    const box = video.getBoundingClientRect();
    return event.clientY >= box.bottom - ignore;
}

function placeCallout(surface: HTMLElement, callout: HTMLElement, event: PointerEvent): void {
    const host = surface.getBoundingClientRect();
    const width = callout.offsetWidth || 160;
    const height = callout.offsetHeight || 64;
    let left = event.clientX - host.left + 12;
    let top = event.clientY - host.top + 16;
    if (left + width > host.width - 8) left = Math.max(8, host.width - width - 8);
    if (top + height > host.height - 8) top = Math.max(8, event.clientY - host.top - height - 12);
    callout.style.left = `${Math.max(8, left)}px`;
    callout.style.top = `${Math.max(8, top)}px`;
}

function sameReading(a: PlaybackPlateReading, b: PlaybackPlateReading): boolean {
    // A moving plate keeps its history while its box changes.
    if (a.boxHistory?.length && a.boxHistory === b.boxHistory) return true;
    return a.number === b.number && a.box.x === b.box.x && a.box.y === b.box.y && a.startSec === b.startSec;
}
