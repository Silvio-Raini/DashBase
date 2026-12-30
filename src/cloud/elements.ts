// DOM helpers shared by the DashBase pages.

export function text(tag: "h1" | "h2" | "h3" | "p" | "span" | "li" | "strong", value: string): HTMLElement {
    return el(tag, "", value);
}

export function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    value = "",
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
}

/** Leaves unchanged text alone, so a selection inside it survives. */
export function setText(node: HTMLElement, value: string): void {
    if (node.textContent !== value) node.textContent = value;
}

export type ButtonVariant = "primary" | "secondary";

export function button(
    label: string,
    onClick: (self: HTMLButtonElement) => void,
    variant: ButtonVariant = "secondary",
): HTMLButtonElement {
    const node = el("button", `dc-btn dc-btn--${variant}`, label);
    node.type = "button";
    node.addEventListener("click", () => onClick(node));
    return node;
}

export function buttonLink(href: string, label: string, variant: ButtonVariant = "secondary"): HTMLAnchorElement {
    const node = el("a", `dc-btn dc-btn--${variant}`, label);
    node.href = href;
    return node;
}

export const ICONS = {
    upload: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M17 8l-5-5-5 5", "M12 3v12"],
    folderUp: [
        "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9l-.81-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
        "M12 10v6",
        "m9 13 3-3 3 3",
    ],
    grid: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"],
    list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
    play: ["M8 5v14l11-7z"],
    download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
    pencil: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"],
    trash: ["M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"],
    check: ["M20 6 9 17l-5-5"],
    plus: ["M5 12h14", "M12 5v14"],
    close: ["M18 6 6 18", "m6 6 12 12"],
    chevronLeft: ["m15 18-6-6 6-6"],
    chevronRight: ["m9 18 6-6-6-6"],
    link: [
        "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
        "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
    ],
    globe: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20", "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", "M2 12h20"],
    plate: ["M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z", "M7 6v12", "M11 12h7"],
    restore: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5"],
    playlist: ["M12 12H3", "M16 6H3", "M12 18H3", "m16 12 5 3-5 3v-6Z"],
} as const;

export function iconAction(
    label: string,
    paths: readonly string[],
    onClick: (self: HTMLButtonElement) => void,
): HTMLButtonElement {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "icon-action";
    node.title = label;
    node.setAttribute("aria-label", label);
    node.append(lucide(paths, paths === ICONS.play));
    node.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick(node);
    });
    return node;
}

export function lucide(paths: readonly string[], filled = false): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", filled ? "currentColor" : "none");
    svg.setAttribute("stroke", filled ? "none" : "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.append(path);
    }
    return svg;
}
