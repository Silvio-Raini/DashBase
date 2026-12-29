// Removal of the start view for local recordings. Kept apart from landing.ts so the hosted
// shell can drop the landing without loading the editor's viewer modules.

import { dom } from "./dom.js";
import { disconnectLandingTopbar } from "./landing-topbar.js";

/**
 * Removes the entire #landing block from the DOM.
 * Unconditional removal is safe: there is no way back to landing until page reload.
 */
export function removeLandingFromDom(): void {
    if (dom.landingRoot?.parentNode) {
        dom.landingRoot.parentNode.removeChild(dom.landingRoot);
        dom.landingRoot = null;
    }
    // Drop every remaining JS root into the detached subtree - any single one
    // keeps it reachable and turns the removal above into a leak. All consumers
    // null-check these refs; there is no way back to landing until reload.
    disconnectLandingTopbar();
    dom.landingCta = null;
    dom.landingDrop = null;
}

/** Drops the start view on every surface that does not open local recordings. */
export function discardLanding(): void {
    document.body.classList.remove("no-trips");
    removeLandingFromDom();
}
