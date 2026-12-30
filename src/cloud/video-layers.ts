// The stack of layers drawn over a camera's picture. Each layer sets its own
// z-index from the --video-layer-* tokens.

import "./video-layers.css";

/**
 * Puts `layer` right above the videos of `tile`. The stack isolates the
 * layers' z-indexes, so camera labels and handles stay on top of all of them.
 */
export function mountVideoLayer(tile: HTMLElement, layer: HTMLElement): void {
    let stack = tile.querySelector<HTMLElement>(":scope > .video-layers");
    if (!stack) {
        stack = document.createElement("div");
        stack.className = "video-layers";
        [...tile.querySelectorAll("video")].at(-1)?.after(stack);
    }
    stack.append(layer);
}
