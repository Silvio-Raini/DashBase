interface PageEmptyOptions {
    title: string;
    hint?: string;
    action?: HTMLElement;
}

/** Centred card for a page without content; the same card as the empty editor. */
export function pageEmpty({ title, hint, action }: PageEmptyOptions): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "page-empty";
    const card = document.createElement("div");
    card.className = "empty-state-card";
    const heading = document.createElement("div");
    heading.className = "empty-state-title";
    heading.textContent = title;
    card.append(heading);
    if (hint) {
        const line = document.createElement("div");
        line.className = "empty-state-hint";
        line.textContent = hint;
        card.append(line);
    }
    if (action) {
        action.classList.add("empty-state-map");
        card.append(action);
    }
    wrap.append(card);
    return wrap;
}
