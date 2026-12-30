// Context menu for one outlined plate in the editor's player.

import { initMenuKeyboard } from "../ui/menu-keyboard.js";
import { modalHost } from "../ui/modal-helper.js";
import { createPopover } from "../ui/popover-lifecycle.js";
import { ct, ctName } from "./copy.js";
import { el, ICONS, lucide } from "./elements.js";
import { NAVIGATE_EVENT } from "./navigation.js";
import type { PlateBox } from "./plate-hit.js";

export interface PlateMenuRequest {
    number: string;
    /** The plate's box in viewport pixels. The menu opens beside it. */
    anchor: PlateBox;
    /** Control that takes the focus back. */
    returnFocus: HTMLElement;
    onEdit: () => void;
    onDelete: () => void;
    onClose: () => void;
}

const EDGE_PX = 8;
const OFFSET_PX = 8;
const DISMISS_EVENTS = [NAVIGATE_EVENT, "popstate", "hashchange", "resize", "blur"] as const;
const FULLSCREEN_EVENTS = ["fullscreenchange", "playerexpansionchange"] as const;

let closeOpen: (() => void) | null = null;

export function isPlateMenuOpen(): boolean {
    return closeOpen !== null;
}

export function closePlateMenu(): void {
    closeOpen?.();
}

export function openPlateMenu(request: PlateMenuRequest): void {
    closePlateMenu();
    const menu = el("div", "overflow-menu plate-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", ctName("plateMenu", request.number));
    const title = el("div", "plate-menu-title", request.number);
    title.setAttribute("aria-hidden", "true");

    const item = (label: string, icon: readonly string[], run: () => void): HTMLButtonElement => {
        const button = el("button", "overflow-menu-btn plate-menu-item");
        button.type = "button";
        button.setAttribute("role", "menuitem");
        const mark = lucide(icon);
        mark.classList.add("overflow-menu-icon");
        button.append(mark, el("span", "overflow-menu-label", label));
        button.addEventListener("click", () => {
            popover.close(true);
            run();
        });
        return button;
    };
    const edit = item(ct("plateMenuEdit"), ICONS.pencil, request.onEdit);
    const remove = item(ct("remove"), ICONS.trash, request.onDelete);
    remove.classList.add("plate-menu-item--danger");
    menu.append(title, edit, remove);

    // The shared popover and keyboard helpers expect an opener element.
    const opener = document.createElement("span");
    const dismiss = (): void => popover.close();
    const onScroll = (event: Event): void => {
        if (!(event.target instanceof Node) || !menu.contains(event.target)) dismiss();
    };
    const releaseKeys = initMenuKeyboard({
        button: opener,
        menu,
        itemSelector: ".plate-menu-item",
        onOpen: () => {},
        onClose: () => popover.close(true),
    });
    // Player shortcuts must not seek or resume behind the open menu.
    menu.addEventListener("keydown", (event) => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey) event.stopPropagation();
    });
    menu.addEventListener("contextmenu", (event) => event.preventDefault());

    const popover = createPopover({
        button: opener,
        panel: menu,
        returnFocusTo: () => request.returnFocus,
        show: () => {
            modalHost().append(menu);
            place(menu, request.anchor);
            closeOpen = dismiss;
            for (const name of DISMISS_EVENTS) window.addEventListener(name, dismiss);
            for (const name of FULLSCREEN_EVENTS) document.addEventListener(name, dismiss);
            window.addEventListener("scroll", onScroll, true);
        },
        hide: () => {
            closeOpen = null;
            for (const name of DISMISS_EVENTS) window.removeEventListener(name, dismiss);
            for (const name of FULLSCREEN_EVENTS) document.removeEventListener(name, dismiss);
            window.removeEventListener("scroll", onScroll, true);
            releaseKeys();
            menu.remove();
            request.onClose();
        },
        afterOpen: () => edit.focus({ preventScroll: true }),
    });
    popover.open();
}

function place(menu: HTMLElement, anchor: PlateBox): void {
    const { width, height } = menu.getBoundingClientRect();
    const viewW = document.documentElement.clientWidth || window.innerWidth;
    const viewH = document.documentElement.clientHeight || window.innerHeight;
    const clamp = (at: number, size: number, view: number): number =>
        Math.max(EDGE_PX, Math.min(at, view - size - EDGE_PX));
    const below = anchor.y + anchor.h + OFFSET_PX;
    const above = anchor.y - OFFSET_PX - height;
    const top = below + height + EDGE_PX <= viewH || above < EDGE_PX ? below : above;
    menu.style.left = `${clamp(anchor.x, width, viewW)}px`;
    menu.style.top = `${clamp(top, height, viewH)}px`;
}
