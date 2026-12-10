import "./product.css";

const PRODUCT_PATHS = new Set([
    "/dashboard",
    "/library",
    "/playlists",
    "/pending",
    "/map",
    "/editor",
    "/trips",
    "/projects",
    "/shares",
    "/login",
]);

/** Hash routes that may load without a DashBase session. */
const PUBLIC_PRODUCT_PATHS = new Set(["/login"]);

let platform: HTMLElement | null = null;
let appStarted = false;
let editorReady: Promise<typeof import("./editor-bridge.js")> | null = null;
/** Last cloud editor surface; Mediathek detail and Ausstehend share one player host. */
let editorSurface: "pending" | "library-detail" | null = null;
/** Serialize route sync so public overlay and platform cannot race. */
let syncQueue: Promise<void> = Promise.resolve();

export function bootDashbaseHost(): void {
    const legacy = new URLSearchParams(location.search);
    if (legacy.get("dashbase") === "1") {
        const assets = legacy.get("assets");
        const hash = assets ? `#/editor?assets=${encodeURIComponent(assets)}` : `#/editor`;
        history.replaceState(null, "", `${location.pathname}${hash}`);
    }
    window.addEventListener("hashchange", () => {
        void sync();
    });
    window.addEventListener("dc:ready", () => {
        void sync();
    });
    void sync();
}

function sync(): Promise<void> {
    syncQueue = syncQueue.then(syncRoute).catch(() => undefined);
    return syncQueue;
}

async function syncRoute(): Promise<void> {
    try {
        await syncRouteBody();
    } finally {
        // Uploads live on document.body and must outlive every hash route.
        const { pinUploadTray } = await import("./upload-tray.js");
        pinUploadTray();
    }
}

async function syncRouteBody(): Promise<void> {
    const route = readHash();
    let path = route.path;
    const params = route.params;
    if (path === "/settings") {
        history.replaceState(null, "", `${location.pathname}${location.search}#/dashboard`);
        path = "/dashboard";
        openSharedSettings();
    }
    if (path === "/editor") {
        const query = params.toString();
        const next = query ? `/pending?${query}` : "/pending";
        history.replaceState(null, "", `${location.pathname}${location.search}#${next}`);
        path = "/pending";
    }
    if (path === "/trips" || path === "/projects" || path === "/shares") {
        history.replaceState(null, "", `${location.pathname}${location.search}#/dashboard`);
        path = "/dashboard";
    }

    if (isPublicPath(path)) {
        document.body.classList.remove("dashbase-editor", "dashbase-pending", "dashbase-library-detail");
        editorSurface = null;
        hidePlatform();
        clearBodyInert();
        const editor = editorReady ? await editorReady : null;
        editor?.hideCloudEditorChrome();
        editor?.suspendCloudEditor();
        const { showPublicLanding } = await import("./public-landing.js");
        await showPublicLanding(normalizePublicPath(path));
        return;
    }

    const { hidePublicLanding } = await import("./public-landing.js");
    hidePublicLanding();

    const active = isProductPath(path);
    if (!active) {
        document.documentElement.removeAttribute("data-product");
        document.body.classList.remove("dashbase-editor", "dashbase-pending", "dashbase-library-detail");
        editorSurface = null;
        hidePlatform();
        clearBodyInert();
        const editor = editorReady ? await editorReady : null;
        editor?.hideCloudEditorChrome();
        return;
    }
    document.documentElement.dataset.product = "dashbase";
    // Pending / Mediathek / Map skip main.ts auth — gate them here before chrome mounts.
    if (requiresSession(path) && !(await hasSession())) {
        document.body.classList.remove("dashbase-editor", "dashbase-pending", "dashbase-library-detail");
        editorSurface = null;
        hidePlatform();
        clearBodyInert();
        const editor = editorReady ? await editorReady : null;
        editor?.hideCloudEditorChrome();
        if (path !== "/login") location.hash = "/login";
        else {
            showPlatform();
            await ensureApp();
        }
        return;
    }
    let ids = (params.get("assets") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
    // Library with an asset id is the recording's detail view; the nav stays on Mediathek.
    const libraryDetail = path === "/library" && ids.length > 0;
    const pendingReview = path === "/pending";
    const editorOpen = pendingReview || libraryDetail;
    const nextSurface: typeof editorSurface = pendingReview ? "pending" : libraryDetail ? "library-detail" : null;
    document.body.classList.toggle("dashbase-editor", editorOpen);
    document.body.classList.toggle("dashbase-library-detail", libraryDetail);
    document.body.classList.toggle("dashbase-pending", pendingReview);
    if (document.title !== "DashBase") document.title = "DashBase";
    const editor = await loadEditor();
    editor.syncProductNav(path);
    if (editorOpen) {
        hidePublicLanding();
        hidePlatform();
        clearBodyInert();
        await ensureApp();
        // Platform must stay hidden after ensureApp — it covers the editor shell.
        hidePlatform();
        clearBodyInert();
        // Same <video> host backs both surfaces; crossing must drop the old session.
        if (editorSurface !== nextSurface) editor.resetCloudEditor();
        if (pendingReview) {
            editor.hideLibraryDetailRail();
            const chosen = await editor.showPendingRail(ids[0] ?? null);
            if (ids.length === 0 && chosen) {
                history.replaceState(
                    null,
                    "",
                    `${location.pathname}${location.search}#/pending?assets=${encodeURIComponent(chosen)}`,
                );
                ids = [chosen];
            }
        } else if (libraryDetail) {
            editor.hidePendingRail();
            if (ids[0]) await editor.showLibraryDetailRail(ids[0]);
        } else {
            editor.hidePendingRail();
            editor.hideLibraryDetailRail();
        }
        if (ids.length > 0) await editor.activateCloudEditor(ids);
        else editor.resetCloudEditor();
        editorSurface = nextSurface;
        return;
    }
    editorSurface = null;
    editor.hidePendingRail();
    editor.hideLibraryDetailRail();
    editor.suspendCloudEditor();
    hidePublicLanding();
    showPlatform();
    await ensureApp();
}

function openSharedSettings(): void {
    const modal = document.getElementById("settings-modal");
    if (!modal?.hidden) return;
    document.getElementById("settings-btn")?.click();
}

function readHash(): { path: string; params: URLSearchParams } {
    const raw = location.hash.replace(/^#/, "");
    const [path, query] = raw.split("?");
    return { path: path ?? "", params: new URLSearchParams(query ?? "") };
}

function isPublicPath(path: string): boolean {
    if (path === "" || path === "/") return true;
    return /^\/v\/[0-9a-f-]{36}$/i.test(path) || /^\/p\/[0-9a-f-]{36}$/i.test(path);
}

function normalizePublicPath(path: string): string {
    return path === "/" ? "" : path;
}

function isProductPath(path: string): boolean {
    return PRODUCT_PATHS.has(path) || path.startsWith("/s/");
}

function requiresSession(path: string): boolean {
    if (path.startsWith("/s/")) return false;
    if (PUBLIC_PRODUCT_PATHS.has(path)) return false;
    return isProductPath(path);
}

async function hasSession(): Promise<boolean> {
    try {
        const { api } = await import("./api.js");
        await api("/api/me");
        return true;
    } catch (err) {
        const { ApiError } = await import("./api.js");
        if (err instanceof ApiError && err.status === 401) return false;
        // Network / server errors: fail closed for private surfaces.
        return false;
    }
}

function ensurePlatform(): HTMLElement {
    if (platform) return platform;
    const node = document.createElement("div");
    node.id = "dashbase-platform";
    node.hidden = true;
    document.body.append(node);
    platform = node;
    return node;
}

function showPlatform(): void {
    // Covering the editor must silence it even if a prior open is still settling.
    for (const video of document.querySelectorAll("video")) {
        if (!video.paused) video.pause();
    }
    const node = ensurePlatform();
    node.hidden = false;
    for (const child of document.body.children) {
        if (!(child instanceof HTMLElement)) continue;
        if (child === node || child.id === "dc-loader" || child.id === "dashbase-public") continue;
        if (child.id === "dashbase-upload-tray") continue;
        if (child.classList.contains("topbar") || child.classList.contains("modal-overlay")) continue;
        // Storage path / migrate dialogs are body-level overlays above the shell.
        if (child.classList.contains("dashbase-storage-path-overlay")) continue;
        child.setAttribute("inert", "");
    }
}

function hidePlatform(): void {
    if (platform) platform.hidden = true;
}

function clearBodyInert(): void {
    for (const child of document.body.children) child.removeAttribute("inert");
}

async function ensureApp(): Promise<void> {
    const node = ensurePlatform();
    if (appStarted) return;
    appStarted = true;
    const { startCloudApp } = await import("./main.js");
    startCloudApp(node);
}

function loadEditor(): Promise<typeof import("./editor-bridge.js")> {
    editorReady ??= import("./editor-bridge.js");
    return editorReady;
}
