interface InertOwner {
    count: number;
    original: boolean;
}

// Fullscreen, dialogs and the mobile drawer can isolate the same element at
// once. Ref-counting owners keeps releasing one from making another's
// background interactive or restoring a stale inert flag.
const owners = new Map<HTMLElement, InertOwner>();

export function acquireInert(element: HTMLElement): () => void {
    let released = false;
    let owner = owners.get(element);
    if (!owner) {
        owner = { count: 0, original: element.inert };
        owners.set(element, owner);
    }
    owner.count++;
    element.inert = true;
    return () => {
        if (released) return;
        released = true;
        const current = owners.get(element);
        if (!current) return;
        if (--current.count === 0) {
            element.inert = current.original;
            owners.delete(element);
        }
    };
}

/** Sets whether `element` is inert on its own. While a dialog or another owner
 *  holds it, the value waits and applies once the last owner releases it. */
export function setBaseInert(element: HTMLElement, isInert: boolean): void {
    const owner = owners.get(element);
    if (owner) owner.original = isInert;
    else element.inert = isInert;
}

// Selectors for nodes DashBase itself puts on the page. Anything else that
// floats above the document is treated as a foreign overlay (extension UI,
// browser chrome injected into the page) and must stay interactive.
const APP_OWNED_SELECTOR = [
    "script",
    "noscript",
    "input",
    "header.topbar",
    "main.layout",
    "[data-nosnippet]",
    ".modal-overlay",
    ".dashbase-storage-path-overlay",
    ".dashbase-topnav",
    ".dashbase-public-signin",
    "#dc-loader",
    "#dc-retry-note",
    "#ingest-progress-bar",
    "#drawer-scrim",
    "#drop-overlay",
    "#ingest-overlay",
    "#recognition-banner",
    "#toast-container",
    "#notif-drawer",
    "#dashbase-platform",
    "#dashbase-public",
    "#dashbase-upload-tray",
    "#capability-gate",
    "#dashbase-describe",
    "#player-mini-progress-tooltip",
    "#event-popup",
    ".dc-onb",
    ".map-morph-portal",
    ".lang-banner",
    ".ez-chart-tooltip",
    ".timeline-range__bubble",
].join(",");

/** True when `element` is a floating overlay the page does not own. */
export function isForeignPageOverlay(element: HTMLElement): boolean {
    if (element.matches(APP_OWNED_SELECTOR)) return false;
    if (element.localName.includes("-")) return true;
    if (element.shadowRoot) return true;
    if (element instanceof HTMLIFrameElement) return true;
    const position = getComputedStyle(element).position;
    return position === "fixed" || position === "sticky" || position === "absolute";
}

export function isolateBackground(active: HTMLElement, exclude?: (element: HTMLElement) => boolean): () => void {
    const releases: Array<() => void> = [];
    for (let child: Element = active; child.parentElement; child = child.parentElement) {
        for (const sibling of child.parentElement.children) {
            if (sibling === child || !(sibling instanceof HTMLElement) || exclude?.(sibling)) continue;
            // Password managers and similar extensions append their own bars to
            // the page. Isolating those nodes leaves the bar visible and dead.
            if (isForeignPageOverlay(sibling)) continue;
            releases.push(acquireInert(sibling));
        }
    }
    return () => {
        for (const release of releases.splice(0)) release();
    };
}
