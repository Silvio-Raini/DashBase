import { formatDuration } from "./asset-display.js";
import { ct } from "./copy.js";
import { lucide } from "./elements.js";
import {
    clampFileTimeSec,
    displayTimeSec,
    fileTimeSec,
    playbackCut,
    playbackDurationSec,
} from "./public-cut-window.js";
import { bindPlateHover, loadPlateHover } from "./plate-hover.js";
import type { VisibleCut } from "./visible-cut.js";

const PLAY_ICON = ["M8 5v14l11-7z"];
const PAUSE_ICON = ["M7 5h3v14H7z", "M14 5h3v14h-3z"];
const FULLSCREEN_ICON = [
    "M8 3H5a2 2 0 0 0-2 2v3",
    "M16 3h3a2 2 0 0 1 2 2v3",
    "M8 21H5a2 2 0 0 1-2-2v-3",
    "M16 21h3a2 2 0 0 0 2-2v-3",
];
const EXIT_FULLSCREEN_ICON = [
    "M8 3v3a2 2 0 0 1-2 2H3",
    "M21 8h-3a2 2 0 0 1-2-2V3",
    "M3 16h3a2 2 0 0 1 2 2v3",
    "M16 21v-3a2 2 0 0 1 2-2h3",
];

type FsVideo = HTMLVideoElement & {
    webkitEnterFullscreen?: () => void;
    webkitExitFullscreen?: () => void;
    webkitDisplayingFullscreen?: boolean;
};

export interface PublicPlayerOptions {
    src: string;
    poster?: string;
    durationSec?: number | null;
    trimStartSec?: number | null;
    trimEndSec?: number | null;
    platesUrl?: string;
}

/** Public and share player: fills the width, keeps the saved cut on the clock. */
export function createPublicPlayer(options: PublicPlayerOptions): HTMLElement {
    const cut = playbackCut(options.durationSec, options.trimStartSec, options.trimEndSec);
    const shell = document.createElement("div");
    shell.className = "public-player-shell";
    const video = document.createElement("video") as FsVideo;
    video.className = "public-player";
    video.playsInline = true;
    video.preload = "metadata";
    if (options.poster) video.poster = options.poster;
    video.src = options.src;
    shell.append(video);

    const syncAspect = (): void => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
            shell.style.setProperty("--public-player-aspect", `${video.videoWidth} / ${video.videoHeight}`);
        }
        fitPublicPlayer(shell);
    };
    video.addEventListener("loadedmetadata", syncAspect);
    bindPublicPlayerFit(shell);

    if (!cut) {
        video.controls = true;
        bindPublicPlateHover(shell, video, options);
        return shell;
    }

    shell.classList.add("has-cut-controls");
    video.controls = false;
    bindCutPlayback(shell, video, cut);
    bindPublicPlateHover(shell, video, options);
    return shell;
}

function bindPublicPlateHover(shell: HTMLElement, video: HTMLVideoElement, options: PublicPlayerOptions): void {
    if (!options.platesUrl) return;
    bindPlateHover({
        surface: shell,
        video,
        load: () => loadPlateHover(options.platesUrl!),
        ignoreBottomPx: 56,
    });
}

function bindCutPlayback(shell: HTMLElement, video: FsVideo, cut: VisibleCut): void {
    const bar = document.createElement("div");
    bar.className = "public-player-bar";
    const play = iconButton(ct("publicPlay"), PLAY_ICON, true);
    const time = document.createElement("span");
    time.className = "public-player-time";
    time.setAttribute("aria-live", "off");
    const seek = document.createElement("input");
    seek.className = "public-player-seek";
    seek.type = "range";
    seek.min = "0";
    seek.max = "1000";
    seek.step = "1";
    seek.value = "0";
    seek.setAttribute("aria-label", ct("publicSeek"));
    const fullscreen = iconButton(ct("publicFullscreen"), FULLSCREEN_ICON, false);
    bar.append(play, time, seek, fullscreen);
    shell.append(bar);

    let isSeeking = false;

    const fileDuration = (): number => (Number.isFinite(video.duration) ? video.duration : cut.endSec);
    const cutDuration = (): number => playbackDurationSec(fileDuration(), cut);

    const paint = (): void => {
        const shown = displayTimeSec(video.currentTime, cut);
        const total = cutDuration();
        time.textContent = `${formatDuration(shown)} / ${formatDuration(total)}`;
        if (!isSeeking) seek.value = String(total > 0 ? Math.round((shown / total) * 1000) : 0);
        seek.setAttribute("aria-valuetext", `${formatDuration(shown)} / ${formatDuration(total)}`);
        const paused = video.paused;
        play.setAttribute("aria-label", paused ? ct("publicPlay") : ct("publicPause"));
        play.title = paused ? ct("publicPlay") : ct("publicPause");
        play.replaceChildren(lucide(paused ? PLAY_ICON : PAUSE_ICON, true));
        const expanded = isPlayerFullscreen(shell, video);
        fullscreen.setAttribute("aria-label", expanded ? ct("publicExitFullscreen") : ct("publicFullscreen"));
        fullscreen.title = expanded ? ct("publicExitFullscreen") : ct("publicFullscreen");
        fullscreen.replaceChildren(lucide(expanded ? EXIT_FULLSCREEN_ICON : FULLSCREEN_ICON));
    };

    const clamp = (): void => {
        const next = clampFileTimeSec(video.currentTime, cut, fileDuration());
        if (Math.abs(video.currentTime - next) > 0.01) video.currentTime = next;
        if (video.currentTime >= cut.endSec - 0.01 && !video.paused) video.pause();
        paint();
    };

    const seekToDisplay = (displaySec: number): void => {
        video.currentTime = fileTimeSec(displaySec, cut, fileDuration());
        paint();
    };

    video.addEventListener("loadedmetadata", () => {
        video.currentTime = cut.startSec;
        clamp();
    });
    video.addEventListener("timeupdate", clamp);
    video.addEventListener("seeked", clamp);
    video.addEventListener("play", () => {
        if (video.currentTime >= cut.endSec - 0.05) video.currentTime = cut.startSec;
        paint();
    });
    video.addEventListener("pause", paint);
    video.addEventListener("ended", () => {
        video.currentTime = cut.endSec;
        paint();
    });

    play.addEventListener("click", () => {
        if (video.paused) void video.play();
        else video.pause();
    });
    video.addEventListener("click", () => {
        if (video.paused) void video.play();
        else video.pause();
    });

    seek.addEventListener("pointerdown", () => {
        isSeeking = true;
    });
    seek.addEventListener("input", () => {
        const total = cutDuration();
        seekToDisplay((Number(seek.value) / 1000) * total);
    });
    const endSeek = (): void => {
        isSeeking = false;
        paint();
    };
    seek.addEventListener("pointerup", endSeek);
    seek.addEventListener("change", endSeek);

    fullscreen.addEventListener("click", () => {
        void togglePlayerFullscreen(shell, video);
    });
    document.addEventListener("fullscreenchange", paint);
    video.addEventListener("webkitbeginfullscreen", paint);
    video.addEventListener("webkitendfullscreen", paint);

    shell.addEventListener("keydown", (event) => {
        if (event.target instanceof HTMLElement && event.target.closest("button, input")) return;
        if (event.key === " " || event.key === "k") {
            event.preventDefault();
            if (video.paused) void video.play();
            else video.pause();
        } else if (event.key === "ArrowRight") {
            event.preventDefault();
            seekToDisplay(displayTimeSec(video.currentTime, cut) + 1);
        } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            seekToDisplay(displayTimeSec(video.currentTime, cut) - 1);
        } else if (event.key === "f") {
            event.preventDefault();
            void togglePlayerFullscreen(shell, video);
        }
    });
    shell.tabIndex = 0;

    paint();
}

function iconButton(label: string, paths: readonly string[], filled: boolean): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "public-player-btn";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.append(lucide(paths, filled));
    return button;
}

function bindPublicPlayerFit(shell: HTMLElement): void {
    const fit = (): void => {
        if (!shell.isConnected) {
            window.removeEventListener("resize", fit);
            window.removeEventListener("orientationchange", fit);
            return;
        }
        fitPublicPlayer(shell);
    };
    window.addEventListener("resize", fit);
    window.addEventListener("orientationchange", fit);
    requestAnimationFrame(fit);
}

/** Caps the player to the visible remainder under the header, at the video ratio. */
function fitPublicPlayer(shell: HTMLElement): void {
    if (isPlayerFullscreen(shell, shell.querySelector("video"))) {
        shell.style.removeProperty("--public-player-max-h");
        return;
    }
    const scroller = shell.closest("#dashbase-public, #dashbase-platform");
    const scrollerBox = scroller instanceof HTMLElement ? scroller.getBoundingClientRect() : null;
    const shellBox = shell.getBoundingClientRect();
    const scrollTop = scroller instanceof HTMLElement ? scroller.scrollTop : 0;
    const topInScroller = scrollerBox ? shellBox.top - scrollerBox.top + scrollTop : shellBox.top;
    const viewport = scroller instanceof HTMLElement ? scroller.clientHeight : window.innerHeight;
    const available = viewport - topInScroller - 8;
    shell.style.setProperty("--public-player-max-h", `${Math.max(120, Math.floor(available))}px`);
}

function isPlayerFullscreen(shell: HTMLElement, video: HTMLVideoElement | null): boolean {
    if (document.fullscreenElement === shell || document.fullscreenElement === video) return true;
    return Boolean(video && (video as FsVideo).webkitDisplayingFullscreen);
}

async function togglePlayerFullscreen(shell: HTMLElement, video: FsVideo): Promise<void> {
    if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
    }
    if (video.webkitDisplayingFullscreen && video.webkitExitFullscreen) {
        video.webkitExitFullscreen();
        return;
    }
    // Shell fullscreen keeps the cut clock and our controls. iOS video fullscreen
    // is the fallback when the element Fullscreen API is missing.
    if (typeof shell.requestFullscreen === "function" && document.fullscreenEnabled) {
        await shell.requestFullscreen();
        return;
    }
    video.webkitEnterFullscreen?.();
}
