import { ApiError, api } from "./api.js";
import { ct } from "./copy.js";
import "./public-landing.css";

interface PublicVideo {
    id: string;
    title: string;
    description: string;
    filename: string;
    durationSec: number | null;
    trimStartSec?: number | null;
    trimEndSec?: number | null;
    recordedAt: string | null;
    hasPoster: boolean;
    visibility: "public" | "unlisted";
}

interface PublicPlaylist {
    id: string;
    name: string;
    visibility: "public" | "unlisted";
}

let host: HTMLElement | null = null;
let renderToken = 0;

export function ensurePublicHost(): HTMLElement {
    if (host) return host;
    const node = document.createElement("div");
    node.id = "dashbase-public";
    node.hidden = true;
    document.body.append(node);
    host = node;
    return node;
}

export function hidePublicLanding(): void {
    renderToken += 1;
    if (host) {
        host.hidden = true;
        host.replaceChildren();
        host.setAttribute("aria-hidden", "true");
    }
    if (document.documentElement.dataset.product === "dashbase-public") {
        document.documentElement.removeAttribute("data-product");
    }
}

/** Renders the public gallery or a video/playlist detail for unlisted/public links. */
export async function showPublicLanding(path: string): Promise<void> {
    const token = ++renderToken;
    const root = ensurePublicHost();
    root.replaceChildren();
    root.removeAttribute("aria-hidden");
    root.hidden = false;
    document.documentElement.dataset.product = "dashbase-public";
    document.title = "DashBase";

    const videoMatch = /^\/v\/([0-9a-f-]{36})$/i.exec(path);
    const playlistMatch = /^\/p\/([0-9a-f-]{36})$/i.exec(path);
    try {
        if (videoMatch?.[1]) {
            await renderVideo(root, videoMatch[1], token);
            return;
        }
        if (playlistMatch?.[1]) {
            await renderPlaylist(root, playlistMatch[1], token);
            return;
        }
        await renderGallery(root, token);
    } finally {
        // A newer route hide/show won while we were awaiting — never leave the overlay up.
        if (token !== renderToken) {
            root.hidden = true;
            root.replaceChildren();
            root.setAttribute("aria-hidden", "true");
        }
    }
}

async function renderGallery(root: HTMLElement, token: number): Promise<void> {
    root.append(publicChrome());
    const page = el("section", "public-page");
    page.append(text("h1", ct("publicGallery")));
    root.append(page);
    try {
        const data = await api<{ videos: PublicVideo[]; playlists: PublicPlaylist[] }>("/api/public/gallery");
        if (token !== renderToken) return;
        if (data.playlists.length > 0) {
            page.append(text("h2", ct("publicPlaylists")));
            const list = el("div", "public-playlist-index");
            for (const playlist of data.playlists) {
                const link = el("a", "public-playlist-chip", playlist.name) as HTMLAnchorElement;
                link.href = `#/p/${encodeURIComponent(playlist.id)}`;
                list.append(link);
            }
            page.append(list);
        }
        if (data.videos.length === 0) {
            page.append(text("p", ct("publicEmpty")));
            return;
        }
        page.append(videoGrid(data.videos));
    } catch {
        if (token !== renderToken) return;
        page.append(text("p", ct("error")));
    }
}

async function renderVideo(root: HTMLElement, id: string, token: number): Promise<void> {
    root.append(publicChrome());
    const page = el("section", "public-page");
    root.append(page);
    try {
        const data = await api<{ video: PublicVideo }>(`/api/public/videos/${id}`);
        if (token !== renderToken) return;
        page.append(backLink());
        page.append(text("h1", data.video.title));
        if (data.video.description) page.append(text("p", data.video.description));
        const video = document.createElement("video");
        video.className = "public-player";
        video.controls = true;
        video.playsInline = true;
        video.preload = "metadata";
        if (data.video.hasPoster) video.poster = `/api/public/videos/${id}/poster`;
        video.src = `/api/public/videos/${id}/content`;
        limitPlayback(video, data.video.trimStartSec, data.video.trimEndSec);
        page.append(video);
        const download = el("button", "button", ct("download")) as HTMLButtonElement;
        download.type = "button";
        download.addEventListener("click", () => openDownloadChoice(data.video));
        page.append(download);
    } catch (err) {
        if (token !== renderToken) return;
        page.append(backLink());
        page.append(text("p", err instanceof ApiError && err.status === 404 ? ct("publicNotFound") : ct("error")));
    }
}

async function renderPlaylist(root: HTMLElement, id: string, token: number): Promise<void> {
    root.append(publicChrome());
    const page = el("section", "public-page");
    root.append(page);
    try {
        const data = await api<{ playlist: PublicPlaylist; videos: PublicVideo[] }>(`/api/public/playlists/${id}`);
        if (token !== renderToken) return;
        page.append(backLink());
        page.append(text("h1", data.playlist.name));
        if (data.videos.length === 0) {
            page.append(text("p", ct("publicEmpty")));
            return;
        }
        page.append(videoGrid(data.videos));
    } catch (err) {
        if (token !== renderToken) return;
        page.append(backLink());
        page.append(text("p", err instanceof ApiError && err.status === 404 ? ct("publicNotFound") : ct("error")));
    }
}

function videoGrid(videos: PublicVideo[]): HTMLElement {
    const grid = el("div", "public-grid");
    for (const video of videos) {
        const card = el("a", "public-card") as HTMLAnchorElement;
        card.href = `#/v/${encodeURIComponent(video.id)}`;
        const thumb = el("div", "public-thumb");
        if (video.hasPoster) {
            const img = document.createElement("img");
            img.alt = "";
            img.src = `/api/public/videos/${video.id}/poster`;
            thumb.append(img);
        }
        card.append(thumb);
        card.append(text("h3", video.title));
        grid.append(card);
    }
    return grid;
}

function publicChrome(): HTMLElement {
    const bar = el("header", "public-top");
    const brand = el("a", "public-brand", ct("product")) as HTMLAnchorElement;
    brand.href = "#/";
    const signIn = el("a", "public-signin", ct("publicSignIn")) as HTMLAnchorElement;
    signIn.href = "#/login";
    bar.append(brand, signIn);
    return bar;
}

function limitPlayback(
    video: HTMLVideoElement,
    start: number | null | undefined,
    end: number | null | undefined,
): void {
    if (start == null || end == null || end - start < 0.2) return;
    const clamp = (): void => {
        if (video.currentTime < start - 0.05) video.currentTime = start;
        if (video.currentTime > end) {
            video.currentTime = end;
            video.pause();
        }
    };
    video.addEventListener("loadedmetadata", clamp);
    video.addEventListener("timeupdate", clamp);
    video.addEventListener("seeked", clamp);
}

function openDownloadChoice(video: PublicVideo): void {
    const existing = document.getElementById("dashbase-download-choice");
    existing?.remove();
    const modal = document.createElement("div");
    modal.id = "dashbase-download-choice";
    modal.className = "modal-overlay export-modal";
    const card = document.createElement("div");
    card.className = "modal-card export-modal-card";
    card.setAttribute("role", "dialog");
    const title = document.createElement("h2");
    title.textContent = ct("download");
    const note = document.createElement("p");
    note.textContent = ct("downloadOriginalNote");
    const actions = document.createElement("div");
    actions.className = "dashbase-describe-actions";
    const original = document.createElement("button");
    original.type = "button";
    original.className = "dc-btn dc-btn--primary";
    original.textContent = ct("downloadOriginal");
    original.addEventListener("click", () => {
        location.href = `/api/public/videos/${video.id}/content?download=1`;
        modal.remove();
    });
    const custom = document.createElement("button");
    custom.type = "button";
    custom.className = "dc-btn dc-btn--secondary";
    custom.textContent = ct("downloadCustom");
    custom.addEventListener("click", () => {
        modal.remove();
        location.hash = `/library?assets=${encodeURIComponent(video.id)}&download=1&mode=custom`;
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "dc-btn dc-btn--ghost";
    close.textContent = ct("close");
    close.addEventListener("click", () => modal.remove());
    actions.append(original, custom, close);
    card.append(title, note, actions);
    modal.append(card);
    modal.addEventListener("click", (event) => {
        if (event.target === modal) modal.remove();
    });
    document.body.append(modal);
}

function backLink(): HTMLAnchorElement {
    const link = el("a", "public-back", ct("publicBack")) as HTMLAnchorElement;
    link.href = "#/";
    return link;
}

function text(tag: "h1" | "h2" | "h3" | "p" | "span", value: string): HTMLElement {
    return el(tag, "", value);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, value = ""): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
}
