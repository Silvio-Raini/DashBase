// Hosted DashBase entry. Wires the shared shell and routes to the requested
// DashBase view. The editor orchestrator in app.ts loads only when an editor
// route opens. The portable build starts from app.ts directly.

// Same cascade order as app.ts: maplibre defaults first, then our styles.
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/index.css";

import { initAppShell } from "./app-shell.js";
import { hydrateAccountSettings } from "./cloud/account-settings.js";
import { bootDashbaseHost, refreshHostInert } from "./cloud/host.js";
import { createLogger } from "./log.js";
import { initLangSuggestionBanner } from "./ui/lang-suggestion-banner.js";
import { clearServiceWorkerAndCaches } from "./ui/reset.js";
import { initSwitchLangModal } from "./ui/switch-lang-modal.js";
import { syncStoredTheme } from "./ui/theme-toggle.js";

const log = createLogger("dashbase");

function revealPage(): void {
    // The inline bootstrap in index.html drops the splash on this event only.
    requestAnimationFrame(() => dispatchEvent(new Event("dashbase:ready")));
}

const isCapabilityFatal = initAppShell();
initSwitchLangModal();
// Browsers that ran the former offline app may still hold its worker and caches.
void clearServiceWorkerAndCaches();
// Shown when the URL locale differs from the browser language.
initLangSuggestionBanner();

const accountSettings = hydrateAccountSettings()
    .then(syncStoredTheme)
    .catch((err: unknown) => {
        log.warn("account settings hydration failed", err);
    });

let editor: Promise<void> | null = null;

function ensureEditor(): Promise<void> {
    editor ??= accountSettings
        .then(() => import("./app.js"))
        .then(() => {
            refreshHostInert();
        });
    return editor;
}

const viewReady = bootDashbaseHost({ ensureEditor, accountSettings });

if (isCapabilityFatal) revealPage();
else void viewReady.then(revealPage);
