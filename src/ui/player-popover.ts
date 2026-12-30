// Player menus stay inside the viewer's clipping boundary, including fullscreen.
// `anchor` may be a getter for a menu that opens from a different button while
// its own one is folded into the overflow menu.
export function initPlayerPopoverPosition(anchor: HTMLElement | (() => HTMLElement), popover: HTMLElement): () => void {
    const anchorElement = typeof anchor === "function" ? anchor : () => anchor;
    const viewer = anchorElement().closest<HTMLElement>(".viewer");
    const bar = anchorElement().closest<HTMLElement>(".player-bar");
    if (!viewer || !bar) return () => {};

    function position(): void {
        if (popover.hidden) return;
        const fullscreen = document.fullscreenElement ?? document.querySelector(".player-expanded");
        const boundary = fullscreen?.contains(popover) ? fullscreen : viewer!;
        const bounds = boundary.getBoundingClientRect();
        const anchorBounds = anchorElement().getBoundingClientRect();
        // A menu moved beside the overflow button rises from the next positioned ancestor.
        const base = popover.offsetParent;
        const bottom =
            base && bar!.contains(base)
                ? Math.min(anchorBounds.top, base.getBoundingClientRect().top)
                : anchorBounds.top;
        const top = boundary === viewer ? visibleTop(viewer) : Math.max(0, bounds.top);
        const padding = 8;
        popover.style.maxWidth = `${Math.max(0, bounds.width - padding * 2)}px`;
        popover.style.maxHeight = `${Math.max(0, bottom - top - padding)}px`;
        popover.style.translate = "0px";
        const rect = popover.getBoundingClientRect();
        const left = Math.max(bounds.left + padding, Math.min(rect.left, bounds.right - rect.width - padding));
        popover.style.translate = `${left - rect.left}px`;
    }

    const visibility = new MutationObserver(position);
    visibility.observe(popover, { attributes: true, attributeFilter: ["hidden"] });
    const resize = new ResizeObserver(position);
    resize.observe(viewer);
    resize.observe(bar);
    resize.observe(popover);
    // Captured, because on phones the page around the viewer scrolls too.
    const onScroll = (event: Event): void => {
        if (!popover.hidden && event.target instanceof Node && event.target.contains(popover)) position();
    };
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
    document.addEventListener("fullscreenchange", position);
    document.addEventListener("playerexpansionchange", position);
    return () => {
        visibility.disconnect();
        resize.disconnect();
        document.removeEventListener("scroll", onScroll, { capture: true });
        document.removeEventListener("fullscreenchange", position);
        document.removeEventListener("playerexpansionchange", position);
    };
}

/** Where the visible part of `element` starts once its ancestors clip it. */
function visibleTop(element: HTMLElement): number {
    let top = Math.max(0, element.getBoundingClientRect().top);
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY !== "visible") top = Math.max(top, parent.getBoundingClientRect().top);
    }
    return top;
}
