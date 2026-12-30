import { ct } from "./copy.js";
import { appHref } from "./navigation.js";
import { routePath } from "./routes.js";

const NAV: { path: string; key: "dashboard" | "library" | "collections" | "plates" | "pending" | "map" }[] = [
    { path: "/dashboard", key: "dashboard" },
    { path: "/library", key: "library" },
    { path: "/playlists", key: "collections" },
    { path: "/plates", key: "plates" },
    { path: "/pending", key: "pending" },
    { path: "/map", key: "map" },
];

/** A stub such as "K" or "Kar". A wider overflow fragment stays, matching the rest of the phone nav. */
const ONE_LETTER_CLIP_PX = 32;

let bar: HTMLElement | null = null;
let statusNode: HTMLElement | null = null;
let fittingNav = false;
let navFitQueued = false;

/** Mounts the product header links and returns their status line. */
export function ensureProductNav(): HTMLElement {
    if (bar && statusNode) return statusNode;
    const node = document.createElement("nav");
    node.className = "dashbase-topnav";
    node.setAttribute("aria-label", "DashBase");
    for (const item of NAV) {
        const link = document.createElement("a");
        link.href = appHref(item.path);
        link.textContent = ct(item.key);
        node.append(link);
    }
    const status = document.createElement("span");
    status.className = "dashbase-topnav-status";
    const topbar = document.querySelector(".topbar");
    const mark = topbar?.querySelector(".dc-mark");
    if (topbar && mark) mark.after(node);
    else document.body.prepend(node);
    topbar?.querySelector(".topbar-spacer")?.before(status);
    bar = node;
    statusNode = status;
    node.addEventListener("scrollend", () => {
        fitNavLabelSlivers(node, node.querySelector('[aria-current="page"]'));
    });
    new ResizeObserver(() => {
        fitNavLabelSlivers(node, node.querySelector('[aria-current="page"]'));
    }).observe(node);
    return status;
}

export function productNavStatus(): HTMLElement | null {
    return statusNode;
}

/** Marks the open page in the product header links. */
export function syncProductNav(activePath: string): void {
    const status = ensureProductNav();
    const current = activePath.split("?")[0] ?? "";
    if (current !== "/pending" && current !== "/library") status.textContent = "";
    if (!bar) return;
    let active: HTMLAnchorElement | null = null;
    for (const link of bar.querySelectorAll("a")) {
        const path = routePath(link.getAttribute("href") ?? "");
        if (path === current) {
            link.setAttribute("aria-current", "page");
            active = link;
            // Keep the open page visible when the links scroll on narrow screens.
            const offset = link.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
            if (offset < bar.scrollLeft || offset + link.offsetWidth > bar.scrollLeft + bar.clientWidth) {
                bar.scrollLeft = offset;
            }
        } else link.removeAttribute("aria-current");
    }
    // Overflow may leave a trailing label such as "Karte" cut to one letter.
    fitNavLabelSlivers(bar, active);
}

export function removeProductNav(): void {
    bar?.remove();
    statusNode?.remove();
    bar = null;
    statusNode = null;
}

/** Keeps overflow from cutting a product-nav label to a fragment such as "K". */
function fitNavLabelSlivers(bar: HTMLElement, current: Element | null): void {
    if (fittingNav) {
        navFitQueued = true;
        return;
    }
    fittingNav = true;
    try {
        fitNavLabelSliversNow(bar, current);
    } finally {
        fittingNav = false;
        if (navFitQueued) {
            navFitQueued = false;
            requestAnimationFrame(() => fitNavLabelSlivers(bar, current));
        }
    }
}

function fitNavLabelSliversNow(bar: HTMLElement, current: Element | null): void {
    bar.style.width = "";
    bar.style.minWidth = "";
    const links = [...bar.querySelectorAll<HTMLElement>("a")];
    if (links.length === 0) return;
    const view = bar.getBoundingClientRect();
    if (view.width === 0) return;
    if (current instanceof HTMLElement) {
        const box = current.getBoundingClientRect();
        if (box.left < view.left || box.right > view.right) {
            bar.scrollLeft += box.left - view.left;
        }
    }
    hideLeadingNavSliver(bar, links);
    hideTrailingNavSliver(bar, links);
    hideLeadingNavSliver(bar, links);
}

function hideLeadingNavSliver(bar: HTMLElement, links: HTMLElement[]): void {
    const view = bar.getBoundingClientRect();
    for (const link of links) {
        const box = link.getBoundingClientRect();
        const visible = visibleNavWidth(box, view);
        if (visible <= 0 || visible + 1 >= box.width) continue;
        if (box.left >= view.left - 0.5) continue;
        if (visible > ONE_LETTER_CLIP_PX) return;
        bar.scrollLeft += Math.ceil(visible);
        return;
    }
}

function hideTrailingNavSliver(bar: HTMLElement, links: HTMLElement[]): void {
    const view = bar.getBoundingClientRect();
    for (const link of links) {
        const box = link.getBoundingClientRect();
        const visible = visibleNavWidth(box, view);
        if (visible <= 0 || visible + 1 >= box.width) continue;
        if (box.right <= view.right + 0.5) continue;
        if (visible > ONE_LETTER_CLIP_PX) return;
        const wholeVisible = links.filter((item) => {
            const itemBox = item.getBoundingClientRect();
            return visibleNavWidth(itemBox, view) + 1 >= itemBox.width;
        }).length;
        // Keep a readable overflow fragment rather than shrinking the row to one label.
        if (wholeVisible <= 1 && visible > 20) return;
        bar.style.minWidth = "0";
        bar.style.width = `${Math.max(0, Math.floor(view.width - visible))}px`;
        return;
    }
}

function visibleNavWidth(box: DOMRect, view: DOMRect): number {
    return Math.max(0, Math.min(box.right, view.right) - Math.max(box.left, view.left));
}
