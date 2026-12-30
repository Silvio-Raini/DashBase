// Shared application shell: locale, diagnostics, theme and topbar chrome.
// The hosted entry runs it before routing; the portable entry runs it from app.ts.

import { applyStaticI18n, getCurrentLang, t } from "./i18n/index.js";
import { createLogger, downloadLogBuffer, getLogBuffer, setLogRules } from "./log.js";
import { initSentry } from "./sentry.js";
import { APP_VERSION } from "./version.js";
import { initCapabilityGate } from "./ui/capability-gate.js";
import { initConnectivity } from "./ui/connectivity.js";
import { dom } from "./ui/dom.js";
import { initLandingTopbar } from "./ui/landing-topbar.js";
import { initLangSwitcher } from "./ui/lang-switcher.js";
import { forceMapProvider, type MapProvider } from "./ui/map-provider.js";
import { getSharedMapTileCacheStats, type SharedTileCacheStats } from "./ui/map-tile-cache.js";
import { confirmDelete } from "./ui/confirm-delete-modal.js";
import { initNotifications } from "./ui/notifications.js";
import { state, type AppState } from "./ui/state.js";
import { initThemeToggle } from "./ui/theme-toggle.js";
import { getThemeChoice, refreshThemeColors } from "./ui/theme.js";
import { initTopbarOverflow } from "./ui/topbar-overflow.js";
import { reloadMapStyleForCurrentTheme } from "./ui/viewer-map-registry.js";

declare global {
    interface Window {
        __everydashcam: {
            state: AppState;
            dom: typeof dom;
            dumpLog: typeof getLogBuffer;
            downloadLog: typeof downloadLogBuffer;
            setLogRules: typeof setLogRules;
            setMapProvider: (provider: MapProvider) => MapProvider;
            mapTileCacheStats: () => SharedTileCacheStats;
        };
        /** Shows the "updating the app" line over the splash/landing. Defined
         *  by the dc-bootstrap inline script in index.html; the asset-retry
         *  reload path below reuses it so both retry layers announce
         *  themselves the same way. */
        __dcRetryNote?: () => void;
    }
}

let isCapabilityFatal: boolean | null = null;

/** Wires the shared shell once. Returns true when the browser lacks a fatal capability. */
export function initAppShell(): boolean {
    isCapabilityFatal ??= wireAppShell();
    return isCapabilityFatal;
}

function wireAppShell(): boolean {
    // --- i18n bootstrap ---
    //
    // Apply translations to static [data-i18n] nodes once, before other
    // handlers that may read button textContent etc. Also sync <html lang>
    // to the resolved locale - the HTML ships as "en" (English baseline for
    // search crawlers and social unfurl bots, see AGENTS.md Localization).
    applyStaticI18n();
    document.documentElement.lang = getCurrentLang();

    // --- crash reporting bootstrap ---
    //
    // Sentry (errors-only) kicked off as early as possible so its global handlers
    // install before the user does anything. No-op unless VITE_SENTRY_DSN is built
    // in AND the user has not opted out in settings (default ON). The SDK is
    // dynamically imported, so an empty DSN ships nothing and the SEO landing entry
    // stays lean. Privacy/scrubbing details live in src/sentry.ts + sentry-scrub.ts.
    if (!__PORTABLE__) initSentry();

    // --- browser capability gate ---
    //
    // Detect missing Web APIs, report the gaps to analytics, and - if a FATAL gap
    // exists (no Web Workers / <video> / file load) - render a blocking gate
    // explaining the problem and what to do. Runs after i18n + analytics bootstrap
    // (so the gate is localized and the metric is sent) and before heavy init.
    //
    // On a fatal gap we still let the UI modules bind (harmless - the gate covers
    // the whole viewport and the realistic fatal cap, "no Web Workers", breaks only
    // ingest), but we skip the eager worker prewarm (prefetchDeferredLibs), which
    // would otherwise throw `new Worker` on a Worker-less browser, and the proactive
    // degraded notice (the gate already says everything). Degraded-but-usable
    // browsers fall through to surfaceDegradedCapabilities() below.
    const capabilityFatal = initCapabilityGate();

    // Sync theme colors and map style when the user changes prefers-color-scheme
    // in the OS or DevTools. Without this the color cache and canvas colors
    // would stay frozen on the original theme.
    const appLog = createLogger("app");
    if (typeof window !== "undefined" && window.matchMedia) {
        window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (ev) => {
            // Only the "auto" choice follows the OS. With an explicit light/dark
            // override the CSS vars and the canvas palette are fixed, so an OS
            // scheme flip changes nothing - skip the cache flush + map/chart repaint.
            if (getThemeChoice() !== "auto") return;
            refreshThemeColors();
            reloadMapStyleForCurrentTheme();
            // The inferred-event strip repaints via its own theme subscription
            // (subscribeThemeChange in initChart), which refreshThemeColors fires -
            // same path applyTheme relies on, so no explicit redraw is needed here.
            // Theme change doesn't reload the page, so the entry stays in
            // the ring buffer for bug reports ("switched to dark, then broke").
            appLog.info("theme changed", { theme: ev.matches ? "dark" : "light" });
        });
    }

    // --- startup ---

    // DevTools convenience handle. Not used in application code.
    // dumpLog/downloadLog are the primary local diagnostic channel for bug
    // reports: no backend - the ~500-entry ring buffer is the local way to get
    // logs out of a user's session (optional Sentry augments it). See
    // src/log.ts + src/sentry.ts.
    window.__everydashcam = {
        state,
        dom,
        dumpLog: getLogBuffer,
        downloadLog: downloadLogBuffer,
        setLogRules,
        setMapProvider: forceMapProvider,
        mapTileCacheStats: getSharedMapTileCacheStats,
    };

    // Global uncaught-error hooks. Regular try/catch misses sync throws from
    // event listeners and unhandled promise rejections. We route both through
    // logger("uncaught") so they end up in the ring buffer for bug reports.
    // Errors from cross-origin scripts and browser extensions arrive with an
    // empty filename or a filename outside our origin - discard as noise.
    const uncaughtLog = createLogger("uncaught");

    // Known noise from DevTools panels (Performance Insights, Lighthouse) and
    // browser extensions. These arrive with an empty filename ("<anonymous>"
    // eval script), pollute the ring buffer, and look like our bugs in reports.
    const NOISE_MESSAGE_PATTERNS: readonly RegExp[] = [
        /__chromium_devtools_/, // Chrome DevTools metrics reporter
        /__lighthouse_/, // Lighthouse extension
        /chrome-extension:\/\//, // any extension leaking through the stack
        // Benign browser behaviour: ResizeObserver fires this when an observer's
        // callback synchronously triggers another resize within the same frame,
        // so the browser defers the next notifications. It's a soft warning that
        // surfaces via window.onerror in Chrome - not an actual exception.
        // See https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver#observation_errors
        /^ResizeObserver loop /,
    ];
    function isNoise(message: string, stack: string | undefined): boolean {
        for (const re of NOISE_MESSAGE_PATTERNS) {
            if (re.test(message)) return true;
            if (stack && re.test(stack)) return true;
        }
        return false;
    }

    window.addEventListener("error", (ev) => {
        const fn = ev.filename;
        if (fn && location.origin && !fn.startsWith(location.origin) && !fn.startsWith("/")) return;
        const message = ev.message || "error";
        const stack = ev.error instanceof Error ? ev.error.stack : undefined;
        if (isNoise(message, stack)) return;
        uncaughtLog.error(message, ev.error ?? { filename: fn, lineno: ev.lineno, colno: ev.colno });
    });
    window.addEventListener("unhandledrejection", (ev) => {
        const reason = ev.reason;
        const message = reason instanceof Error ? reason.message : String(reason);
        const stack = reason instanceof Error ? reason.stack : undefined;
        if (isNoise(message, stack)) return;
        uncaughtLog.error("unhandled promise rejection", reason);
    });

    // Hand-mirrored with the boot-time asset retry in index.html (dc-bootstrap):
    // same key, same cap, same backoff ladder - reloads spent there and here
    // draw from one budget. The budget returns only after 30s of uptime AND
    // with no retry pending (dc-bootstrap checks #dc-retry-note - the note this
    // handler shows below doubles as that signal). Clearing on dashbase:ready alone
    // would let a boot that succeeds moments before a lazy chunk 404s keep
    // resetting the counter - an unbounded reload loop through the whole
    // edge-propagation window; clearing on a bare 30s timer would do the same
    // past the ladder rungs that outwait it.
    const ASSET_RETRY_STORAGE_KEY = "dc-asset-retry";
    const ASSET_RETRY_MAX_ATTEMPTS = 4;
    const ASSET_RETRY_BACKOFF_MS = [4000, 15000, 45000, 90000];

    // A lazy chunk that fails to load means the deployment changed under this
    // session: the CF-edge propagation window right after a release, or a
    // long-lived tab importing a chunk the new deployment no longer ships
    // (docs/deploy.md, "Deployment pipeline"). Reload only while there is
    // nothing to lose - with trips loaded or an ingest running a reload would
    // destroy the tab's in-memory state, so the import rejection flows to the
    // caller's error path instead (and gets logged by the handlers above). The
    // reload waits out the same ladder as the boot-time retry and shows the
    // same "updating" note: the skew window lasts seconds to minutes, so an
    // immediate reload would just burn the budget into a visible flicker.
    let assetRetryReloadArmed = false;
    if (!__PORTABLE__)
        window.addEventListener("vite:preloadError", (ev) => {
            if (state.trips.length > 0 || state.ingestController !== null) return;
            // Offline a reload cannot fetch the missing chunk anyway - don't burn a
            // retry from the budget; the failure surfaces through the usual error
            // paths (the boot-time retry in dc-bootstrap waits for `online` instead).
            if (navigator.onLine === false) return;
            if (assetRetryReloadArmed) {
                // A reload is already scheduled; a second failing chunk changes
                // nothing - just keep Vite from rethrowing.
                ev.preventDefault();
                return;
            }
            let attempts = 0;
            try {
                attempts = Number.parseInt(sessionStorage.getItem(ASSET_RETRY_STORAGE_KEY) ?? "0", 10) || 0;
                if (attempts >= ASSET_RETRY_MAX_ATTEMPTS) return;
                sessionStorage.setItem(ASSET_RETRY_STORAGE_KEY, String(attempts + 1));
            } catch {
                // Storage unavailable: no way to cap - a visible failure beats a
                // potential reload loop.
                return;
            }
            assetRetryReloadArmed = true;
            ev.preventDefault();
            window.__dcRetryNote?.();
            setTimeout(() => {
                // The backoff wait opened a window for the user to start something:
                // re-check, and step down (note included) rather than destroy it.
                if (state.trips.length > 0 || state.ingestController !== null) {
                    document.getElementById("dc-retry-note")?.remove();
                    return;
                }
                location.reload();
                // In-bounds by construction: attempts < MAX_ATTEMPTS = ladder length.
            }, ASSET_RETRY_BACKOFF_MS[attempts]!);
        });

    // --- startup info log ---
    //
    // Logged once per page load as the FIRST ring-buffer entry, so every
    // subsequent error in a bug report has context: build version, browser,
    // viewport, theme, locale, hardware. Without this, "something is broken
    // for this user" investigations stall immediately.
    //
    // Level=info; prod default min=warn, so it doesn't appear in the console
    // but is always captured in the buffer. Visible via __everydashcam.downloadLog().
    {
        let localStorageWorks = false;
        try {
            const k = "__everydashcam:probe";
            localStorage.setItem(k, "1");
            localStorage.removeItem(k);
            localStorageWorks = true;
        } catch {
            // localStorage blocked - private mode on some browsers.
        }
        appLog.info("app started", {
            version: APP_VERSION,
            edition: __PORTABLE__ ? "portable" : "web",
            userAgent: navigator.userAgent,
            lang: navigator.language,
            resolvedLang: getCurrentLang(),
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
            viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
            screen: { w: screen.width, h: screen.height },
            theme: window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
            online: navigator.onLine,
            hardwareConcurrency: navigator.hardwareConcurrency,
            // deviceMemory is Chromium-only (W3C Device Memory API, not
            // implemented in FF/Safari). Undefined on non-Chrome is correct.
            deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
            localStorageWorks,
            serviceWorkerSupported: "serviceWorker" in navigator,
        });
    }

    // Async storage estimate. Separate log entry - doesn't block startup.
    // navigator.storage.estimate is absent on Safari < 16.4 - just no entry.
    if (navigator.storage?.estimate) {
        navigator.storage
            .estimate()
            .then((est) => {
                appLog.info("storage estimate", { quota: est.quota, usage: est.usage });
            })
            .catch((err: unknown) => {
                appLog.warn("storage estimate failed", err);
            });
    }

    // Portable opens on the folder card.
    if (__PORTABLE__) initLandingTopbar();

    // Initialize PRE-TRIP modules. Heavy modules (map, Chart.js, player, rAF loop)
    // stay in src/ui/trip-ui-init.ts until the first trip is opened.

    // UX-24: init theme-toggle FIRST so applyTheme sets the class on <html>
    // before the rest of the UI renders. Without this, users with stored=dark
    // and system=light see a light-palette flash.
    initThemeToggle({
        onThemeChange: () => {
            reloadMapStyleForCurrentTheme();
        },
    });

    if (!__PORTABLE__) initLangSwitcher();
    // Topbar overflow-bar: when the header shrinks, low-priority buttons
    // (theme/feedback/install) move into the kebab menu. Must run after
    // initThemeToggle/initLangSwitcher - they bind handlers to the original
    // buttons, and the clone in the overflow menu forwards the click to the
    // original.
    initTopbarOverflow();
    // Notifications: wires up the bell button + toast container. Safe to call
    // before any notify() - the store buffers entries and the UI catches up.
    initNotifications((count, opener) =>
        confirmDelete({
            title: t("confirmDelete.notifications.title", { n: count }),
            body: t("confirmDelete.notifications.body"),
            confirmLabel: t("notif.drawer.clear"),
            opener,
        }),
    );
    // Connectivity tracking for map recovery and asset downloads.
    initConnectivity();

    return capabilityFatal;
}
