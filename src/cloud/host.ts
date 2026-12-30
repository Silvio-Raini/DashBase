import "./product.css";
import "./public-landing.css";
import { createLogger } from "../log.js";
import { cancelDeleteConfirmation } from "../ui/confirm-delete-modal.js";
import { isForeignPageOverlay, setBaseInert } from "../ui/inert-background.js";
import { discardLanding } from "../ui/landing-removal.js";
import { initLandingTopbar } from "../ui/landing-topbar.js";
import { api } from "./api.js";
import { ct } from "./copy.js";
import { appHref, canonicalizeAddress, installNavigation, navigate, replaceRoute } from "./navigation.js";
import { removeProductNav, syncProductNav } from "./product-nav.js";
import { hidePublicLanding, showPublicLanding } from "./public-landing.js";
import { type DashbaseRoute, productSurface, readRoute, requiresSession, resolveRoute } from "./routes.js";
import { isSetupOpen, showSetup } from "./setup.js";

type EditorBridge = typeof import("./editor-bridge.js");
type CloudApp = typeof import("./main.js");
type SettingsModal = typeof import("../ui/settings-modal.js");
type EditorRoute = Extract<DashbaseRoute, { kind: "editor" }>;

interface HostOptions {
    /** Loads and wires the editor orchestrator in app.ts on first use. */
    ensureEditor: () => Promise<void>;
    /** Settles once the account's stored preferences are applied. */
    accountSettings: Promise<unknown>;
}

const log = createLogger("dashbase-host");

let platform: HTMLElement | null = null;
let cloudApp: Promise<CloudApp> | null = null;
let bridge: EditorBridge | null = null;
let ensureEditor: () => Promise<void> = () => Promise.resolve();
let accountSettings: Promise<unknown> = Promise.resolve();
let settingsModal: Promise<SettingsModal> | null = null;
let isSettingsWired = false;
/** Last cloud editor surface; Mediathek detail and Ausstehend share one player host. */
let editorSurface: EditorRoute["surface"] | null = null;
/** Serialize route sync so public overlay and platform cannot race. */
let syncQueue: Promise<void> = Promise.resolve();
let onViewReady: (() => void) | null = null;
/** Session state of the current product route; null where processing is not shown. */
let isProductSession: boolean | null = null;

/** Starts the DashBase router and resolves once the first target view is ready. */
export function bootDashbaseHost(options: HostOptions): Promise<void> {
    ensureEditor = options.ensureEditor;
    accountSettings = options.accountSettings;
    wireSettingsButton();
    const legacy = new URLSearchParams(location.search);
    if (legacy.get("dashbase") === "1") {
        const assets = legacy.get("assets");
        replaceRoute(assets ? `/pending?assets=${encodeURIComponent(assets)}` : "/pending");
    }
    const ready = new Promise<void>((resolve) => {
        onViewReady = resolve;
    });
    installNavigation(sync);
    sync();
    return ready;
}

/** Re-applies the platform's inert background after the editor adds body nodes. */
export function refreshHostInert(): void {
    if (platform && !platform.hidden) showPlatform();
}

function sync(): void {
    // The confirmation sits outside the page that this route change replaces.
    cancelDeleteConfirmation();
    syncQueue = syncQueue.then(syncRoute).catch((err: unknown) => {
        log.error("route sync failed", err);
        markViewReady();
    });
}

function markViewReady(): void {
    onViewReady?.();
    onViewReady = null;
}

async function syncRoute(): Promise<void> {
    isProductSession = null;
    try {
        await showRoute();
    } finally {
        // Uploads live on document.body and must outlive every route.
        const { pinUploadTray, watchProcessing } = await import("./upload-tray.js");
        pinUploadTray();
        if (isProductSession !== null) watchProcessing(isProductSession);
    }
    markViewReady();
}

async function showRoute(): Promise<void> {
    canonicalizeAddress();
    if (await isSetupOpen()) {
        openSetup();
        return;
    }
    document.documentElement.classList.remove("dashbase-setup");
    const raw = readRoute();
    let route = resolveRoute(raw.path, raw.params);
    if (raw.path === "/editor") {
        const query = raw.params.toString();
        replaceRoute(query ? `/pending?${query}` : "/pending");
    } else if (route.kind === "cms" && raw.path !== route.path) {
        replaceRoute(route.path);
    }
    if (raw.path === "/settings") openSharedSettings();

    document.documentElement.dataset.product = productSurface(route);
    if (route.kind !== "editor") closeEditorSurface();
    // The folder card belongs to the local editor, which only browser tests build.
    if (route.kind !== "editor" || route.surface !== "local") discardLanding();

    if (route.kind === "gallery") {
        hidePlatform();
        clearBodyInert();
        await showGallery(route.path);
        return;
    }

    hidePublicLanding();
    hidePublicSignIn();
    const isLocal = route.kind === "editor" && route.surface === "local";
    const isSignedIn = !isLocal && (await hasSession());
    if (requiresSession(route) && !isSignedIn) {
        replaceRoute("/login");
        route = resolveRoute("/login");
        closeEditorSurface();
    }
    if (!isLocal) isProductSession = isSignedIn;
    setBrandHref(isSignedIn || isLocal ? appHref("/dashboard") : appHref("/"));
    if (document.title !== "DashBase") document.title = "DashBase";
    // Login and share pages have no product links for signed-out visitors.
    if (isSignedIn) syncProductNav(route.path);
    else clearProductChrome();

    if (route.kind === "editor") {
        await showEditor(route);
        return;
    }

    const app = await loadCloudApp();
    showPlatform();
    await app.renderCloudApp();
}

/** A new installation has one view for every address until the first visitor has an account. */
function openSetup(): void {
    const root = document.documentElement;
    // Another address must not empty a form that is being filled in.
    if (root.classList.contains("dashbase-setup")) return;
    root.classList.add("dashbase-setup");
    root.dataset.product = "dashbase";
    document.title = "DashBase";
    discardLanding();
    showPlatform();
    showSetup(ensurePlatform(), () => {
        if (readRoute().path === "/dashboard") sync();
        else navigate("/dashboard");
    });
}

async function showGallery(path: string): Promise<void> {
    setBrandHref(appHref("/"));
    clearProductChrome();
    if (await hasSession()) {
        hidePublicSignIn();
        syncProductNav("");
    } else {
        showPublicSignIn();
    }
    await showPublicLanding(path);
}

async function showEditor(route: EditorRoute): Promise<void> {
    // Surface classes must land before the editor starts: the landing dock
    // observes a card that hosted CSS otherwise keeps display:none.
    document.body.classList.add("dashbase-editor");
    document.body.classList.toggle("dashbase-pending", route.surface === "pending");
    document.body.classList.toggle("dashbase-library-detail", route.surface === "library-detail");
    document.body.classList.toggle("dashbase-local", route.surface === "local");
    hidePlatform();
    clearBodyInert();
    // Map settings controls are created with the modal. Editor tests read them
    // before the settings button is opened, so the editor route loads it too.
    const [editor] = await Promise.all([loadBridge(), loadCloudApp(), loadSettingsModal()]);
    if (route.surface === "local") {
        editor.hidePendingRail();
        editor.hideLibraryDetailRail();
        editor.syncLocalDrawerLabel();
        editorSurface = "local";
        initLandingTopbar();
        return;
    }
    // Same <video> host backs both surfaces; crossing must drop the old session.
    if (editorSurface !== route.surface) editor.resetCloudEditor();
    let ids = route.assets;
    if (route.surface === "pending") {
        editor.hideLibraryDetailRail();
        const chosen = await editor.showPendingRail(ids[0] ?? null);
        if (ids.length === 0 && chosen) {
            replaceRoute(`/pending?assets=${encodeURIComponent(chosen)}`);
            ids = [chosen];
        }
    } else {
        editor.hidePendingRail();
        if (ids[0]) await editor.showLibraryDetailRail(ids[0]);
    }
    editorSurface = route.surface;
    if (ids.length === 0) {
        editor.resetCloudEditor();
        return;
    }
    // The clip download shows its own progress; the editor surface is ready now.
    const activation = editor.activateCloudEditor(ids);
    markViewReady();
    await activation;
}

function closeEditorSurface(): void {
    document.body.classList.remove("dashbase-editor", "dashbase-pending", "dashbase-library-detail", "dashbase-local");
    editorSurface = null;
    if (!bridge) return;
    bridge.hidePendingRail();
    bridge.hideLibraryDetailRail();
    bridge.syncLocalDrawerLabel();
    bridge.suspendCloudEditor();
}

function clearProductChrome(): void {
    if (bridge) bridge.hideCloudEditorChrome();
    else removeProductNav();
}

async function loadBridge(): Promise<EditorBridge> {
    if (bridge) return bridge;
    const [loaded] = await Promise.all([import("./editor-bridge.js"), ensureEditor()]);
    bridge = loaded;
    return loaded;
}

function loadCloudApp(): Promise<CloudApp> {
    cloudApp ??= Promise.all([import("./main.js"), accountSettings]).then(([app]) => {
        app.startCloudApp(ensurePlatform());
        return app;
    });
    return cloudApp;
}

function loadSettingsModal(): Promise<SettingsModal> {
    settingsModal ??= Promise.all([import("../ui/settings-modal.js"), accountSettings]).then(([modal]) => {
        modal.initSettingsModal();
        isSettingsWired = true;
        return modal;
    });
    return settingsModal;
}

/** The settings modal and its account panel load on first use, without the editor. */
function wireSettingsButton(): void {
    document.getElementById("settings-btn")?.addEventListener("click", () => {
        // The gallery does not load the cloud app, which fills the account panel.
        void loadCloudApp().catch((err: unknown) => log.error("account settings panel failed", err));
        if (isSettingsWired) return;
        loadSettingsModal()
            .then((modal) => modal.showSettingsModal())
            .catch((err: unknown) => log.error("settings init failed", err));
    });
}

function setBrandHref(href: string): void {
    const mark = document.querySelector<HTMLAnchorElement>(".dc-mark");
    if (mark) mark.href = href;
}

function showPublicSignIn(): void {
    const topbar = document.querySelector(".topbar");
    if (!topbar || document.getElementById("dashbase-public-signin")) return;
    const link = document.createElement("a");
    link.id = "dashbase-public-signin";
    link.className = "dashbase-public-signin";
    link.href = appHref("/login");
    link.textContent = ct("publicSignIn");
    const lang = topbar.querySelector(".lang-wrap");
    if (lang) lang.after(link);
    else topbar.append(link);
}

function hidePublicSignIn(): void {
    document.getElementById("dashbase-public-signin")?.remove();
}

function openSharedSettings(): void {
    const modal = document.getElementById("settings-modal");
    if (!modal?.hidden) return;
    document.getElementById("settings-btn")?.click();
}

async function hasSession(): Promise<boolean> {
    try {
        await api("/api/me");
        return true;
    } catch {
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
        if (child.id === "dashbase-upload-tray" || child.id === "capability-gate") continue;
        // Toasts and the bell drawer live on document.body so they can sit above
        // every surface. Leaving them inert lets clicks fall through onto the
        // topbar or the page, so "Clear all" never receives the press.
        if (child.id === "toast-container" || child.id === "notif-drawer") continue;
        if (child.classList.contains("topbar") || child.classList.contains("modal-overlay")) continue;
        // Storage path / migrate dialogs are body-level overlays above the shell.
        if (child.classList.contains("dashbase-storage-path-overlay")) continue;
        // Extension and browser popups are extra body nodes. Inert would leave
        // them visible while clicks fall through onto the topbar or the page.
        if (isForeignPageOverlay(child)) {
            setBaseInert(child, false);
            continue;
        }
        setBaseInert(child, true);
    }
}

function hidePlatform(): void {
    if (platform) platform.hidden = true;
}

// A dialog opened over the platform can outlive the route change. Its release
// must not bring back the platform's inert background.
function clearBodyInert(): void {
    for (const child of document.body.children) {
        if (child instanceof HTMLElement) setBaseInert(child, false);
        else child.removeAttribute("inert");
    }
}
