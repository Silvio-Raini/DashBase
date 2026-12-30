// One confirmation dialog for every action that deletes or removes data.
// Cancel holds the initial focus, so a reflexive Enter deletes nothing.

import { t } from "../i18n/index.js";
import { activateModal, deactivateModal, wireBackdropDismiss } from "./modal-helper.js";

export interface DeleteConfirmation {
    title: string;
    /** Name of the item that goes away. */
    subject?: string;
    /** Second line under the subject, such as a file name. */
    detail?: string;
    /** What deleting does. */
    body: string;
    confirmLabel: string;
    /** For callers whose copy comes from another dictionary. */
    cancelLabel?: string;
    /** Control that gets the focus back; pointer clicks don't focus buttons everywhere. */
    opener?: HTMLElement | null;
}

const ID = "confirm-delete";
const ROUTE_EVENTS = ["popstate", "hashchange"] as const;

let cancelOpen: (() => void) | null = null;

/** Closes an open confirmation without deleting, for example when the page behind it changes. */
export function cancelDeleteConfirmation(): void {
    cancelOpen?.();
}

/** Resolves true only when the user confirms. Opening another confirmation cancels this one. */
export function confirmDelete(request: DeleteConfirmation): Promise<boolean> {
    cancelDeleteConfirmation();
    return new Promise((resolve) => {
        const root = node("div", "export-modal modal-overlay confirm-delete");
        root.id = ID;
        root.setAttribute("role", "dialog");
        root.setAttribute("aria-modal", "true");
        root.setAttribute("aria-labelledby", `${ID}-title`);
        root.setAttribute("aria-describedby", `${ID}-content`);

        const card = node("div", "export-modal-card modal-card confirm-delete-card");
        const title = node("h2", "export-modal-title confirm-delete-title", request.title);
        title.id = `${ID}-title`;

        const content = node("div", "confirm-delete-content");
        content.id = `${ID}-content`;
        if (request.subject) {
            const subject = node("div", "confirm-delete-subject");
            subject.append(node("strong", "confirm-delete-name", request.subject));
            if (request.detail && request.detail !== request.subject) {
                subject.append(node("span", "confirm-delete-detail", request.detail));
            }
            content.append(subject);
        }
        content.append(node("p", "confirm-delete-body", request.body));

        let isSettled = false;
        const finish = (isConfirmed: boolean): void => {
            if (isSettled) return;
            isSettled = true;
            cancelOpen = null;
            for (const name of ROUTE_EVENTS) window.removeEventListener(name, cancel);
            // Releasing first moves the toast stack back out of this root.
            deactivateModal(root);
            root.remove();
            resolve(isConfirmed);
        };
        const cancel = (): void => finish(false);

        const cancelButton = action("dc-btn--secondary", "cancel", request.cancelLabel ?? t("confirmDelete.cancel"));
        cancelButton.addEventListener("click", cancel);
        const confirmButton = action("dc-btn--danger", "confirm", request.confirmLabel);
        confirmButton.addEventListener("click", (event) => {
            // The second click of a double click on the opener can land here.
            if (event.detail > 1) return;
            finish(true);
        });
        const actions = node("div", "export-modal-actions confirm-delete-actions");
        actions.append(cancelButton, confirmButton);

        card.append(title, content, actions);
        root.append(card);
        wireBackdropDismiss(root, cancel);
        for (const name of ROUTE_EVENTS) window.addEventListener(name, cancel);
        cancelOpen = cancel;
        document.body.append(root);
        activateModal(root, { onClose: cancel, initialFocus: cancelButton, returnFocus: request.opener });
    });
}

function action(variant: string, name: string, label: string): HTMLButtonElement {
    const button = node("button", `dc-btn ${variant} confirm-delete-${name}`, label);
    button.type = "button";
    return button;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    element.className = className;
    if (text) element.textContent = text;
    return element;
}

/** Asks before a kept marker is deleted. */
export function confirmDeleteMarker(text: string, opener: HTMLElement, time?: string): Promise<boolean> {
    return confirmDelete({
        title: t("confirmDelete.marker.title"),
        subject: text.trim() || t("marker.untitled"),
        detail: time,
        body: t("confirmDelete.marker.body"),
        confirmLabel: t("markerModal.delete"),
        opener,
    });
}
