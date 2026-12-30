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
        link.href = appHref(item.path);
        link.textContent = ct(item.key);
        if (item.key === "plates") link.dataset.nav = "plates";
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

/** Marks the open page in the product header links. Public and share pages hide plates. */
export function syncProductNav(activePath: string): void {
    const status = ensureProductNav();
    const current = activePath.split("?")[0] ?? "";
    if (current !== "/pending" && current !== "/library") status.textContent = "";
    if (!bar) return;
    const plates = bar.querySelector<HTMLAnchorElement>('[data-nav="plates"]');
    if (plates) plates.hidden = isPublicOrShare(current);
    for (const link of bar.querySelectorAll("a")) {
        const path = routePath(link.getAttribute("href") ?? "");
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

function isPublicOrShare(path: string): boolean {
    return path === "" || path.startsWith("/s/") || path.startsWith("/v/") || path.startsWith("/p/");
}
