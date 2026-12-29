import { ct } from "./copy.js";

const NAV: { hash: string; key: "dashboard" | "library" | "collections" | "pending" | "map" }[] = [
    { hash: "#/dashboard", key: "dashboard" },
    { hash: "#/library", key: "library" },
    { hash: "#/playlists", key: "collections" },
    { hash: "#/pending", key: "pending" },
    { hash: "#/map", key: "map" },
];

let bar: HTMLElement | null = null;
let statusNode: HTMLElement | null = null;

/** Mounts the product header links and returns their status line. */
export function ensureProductNav(): HTMLElement {
    if (bar && statusNode) return statusNode;
    const node = document.createElement("nav");
    node.className = "dashbase-topnav";
    node.setAttribute("aria-label", "DashBase");
    for (const item of NAV) {
        const link = document.createElement("a");
        link.href = item.hash;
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
    for (const link of bar.querySelectorAll("a")) {
        const path = (link.getAttribute("href") ?? "").replace(/^#/, "").split("?")[0] ?? "";
        if (path === current) {
            link.setAttribute("aria-current", "page");
            // Keep the open page visible when the links scroll on narrow screens.
            const offset = link.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
            if (offset < bar.scrollLeft || offset + link.offsetWidth > bar.scrollLeft + bar.clientWidth) {
                bar.scrollLeft = offset;
            }
        } else link.removeAttribute("aria-current");
    }
}

export function removeProductNav(): void {
    bar?.remove();
    statusNode?.remove();
    bar = null;
    statusNode = null;
}
