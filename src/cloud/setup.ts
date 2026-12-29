import { type I18nKey, t } from "../i18n/index.js";
import { accountErrorText, accountForm, repeatedPassword } from "./account-form.js";
import { api } from "./api.js";
import { addPasskey, type CreationOptions, hasPasskeySupport, savePasskey } from "./passkeys.js";
import "./styles.css";

/** Long enough for a slow server, short enough to open local recordings without one. */
const STATUS_TIMEOUT_MS = 4000;

let isAccountKnown = false;

/** True while nobody has created the account. Without an API there is nothing to set up. */
export async function isSetupOpen(): Promise<boolean> {
    if (isAccountKnown) return false;
    try {
        const signal = AbortSignal.timeout(STATUS_TIMEOUT_MS);
        const { isRequired } = await api<{ isRequired?: boolean }>("/api/setup", { signal });
        isAccountKnown = !isRequired;
        return !isAccountKnown;
    } catch {
        return false;
    }
}

/** Shows the only view of a new installation: the account form, then the offer to save a passkey. */
export function showSetup(host: HTMLElement, onDone: () => void): void {
    const { node } = accountForm(
        {
            email: { label: "account.email.label", type: "email", autocomplete: "email" },
            username: { label: "account.username.label", autocomplete: "username" },
            password: { label: "account.password.new", type: "password", autocomplete: "new-password" },
            repeat: { label: "account.password.repeat", type: "password", autocomplete: "new-password" },
        },
        { label: "account.setup.submit", className: "dc-btn dc-btn--primary" },
        async (fields) => {
            const password = repeatedPassword(fields.password, fields.repeat);
            const { passkey } = await api<{ passkey: CreationOptions | null }>("/api/setup", {
                method: "POST",
                body: JSON.stringify({ email: fields.email.value, username: fields.username.value, password }),
            });
            isAccountKnown = true;
            if (passkey && hasPasskeySupport()) offerPasskey(host, passkey, password, onDone);
            else onDone();
        },
    );
    node.classList.add("auth");
    node.prepend(heading("account.setup.title"), paragraph("account.setup.intro"));
    host.replaceChildren(node);
}

/** Opens the browser's prompt at once. The card behind it stays for a retry after a refusal. */
function offerPasskey(host: HTMLElement, options: CreationOptions, password: string, onDone: () => void): void {
    const card = document.createElement("section");
    card.className = "auth";
    const note = document.createElement("p");
    note.className = "account-error";
    note.setAttribute("role", "alert");
    note.hidden = true;
    const add = action("account.passkeys.add", "dc-btn dc-btn--primary", () => {
        // The first challenge may be used up or expired by now.
        run(() => addPasskey("", password));
    });
    const skip = action("account.setup.passkey.skip", "dc-btn dc-btn--secondary", onDone);
    const run = (save: () => Promise<void>): void => {
        note.hidden = true;
        add.disabled = true;
        save()
            .then(onDone)
            .catch((err: unknown) => {
                note.textContent = accountErrorText(err);
                note.hidden = false;
                add.disabled = false;
            });
    };
    card.append(heading("account.setup.passkey.title"), paragraph("account.passkeys.description"), note, add, skip);
    host.replaceChildren(card);
    run(() => savePasskey(options, ""));
}

function heading(key: I18nKey): HTMLElement {
    const node = document.createElement("h1");
    node.textContent = t(key);
    return node;
}

function paragraph(key: I18nKey): HTMLElement {
    const node = document.createElement("p");
    node.textContent = t(key);
    return node;
}

function action(key: I18nKey, className: string, onClick: () => void): HTMLButtonElement {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    node.textContent = t(key);
    node.addEventListener("click", onClick);
    return node;
}
