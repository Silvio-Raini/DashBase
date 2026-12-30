import { t } from "../i18n/index.js";
import type { I18nKey } from "../i18n/keys.js";
import { confirmDelete } from "../ui/confirm-delete-modal.js";
import { formatDate } from "../ui/date-format.js";
import { notify } from "../ui/notifications.js";
import { accountErrorText, accountForm, addAccountHint, repeatedPassword } from "./account-form.js";
import { api } from "./api.js";
import { addPasskey, hasPasskeySupport, reportAcceptedPasskeys } from "./passkeys.js";

interface Account {
    email: string;
    /** Null until an account from before usernames chooses one. */
    username: string | null;
    displayName: string;
}

interface PasskeyList {
    /** Null when this address cannot have passkeys. */
    rpId: string | null;
    userHandle: string;
    passkeys: { id: string; name: string; createdAt: string; lastUsedAt: string | null }[];
}

const SUBMIT_CLASS = "dc-btn dc-btn--primary";
const SECONDARY_CLASS = "dc-btn dc-btn--secondary";

/** Profile, password and passkeys of the signed-in account. `onChange` reloads the settings section. */
export function createAccountPanel(me: Account, onChange: () => void): HTMLElement {
    const panel = document.createElement("div");
    panel.className = "account-panel";
    const done = (messageKey: I18nKey): void => {
        notify({ severity: "info", messageKey });
        onChange();
    };
    panel.append(
        profileForm(me, () => done("account.saved")),
        section(
            "account.password.label",
            passwordForm(me, () => done("account.password.changed")),
        ),
        section("account.passkeys.title", passkeySection()),
    );
    return panel;
}

function profileForm(me: Account, onSaved: () => void): HTMLElement {
    const savedUsername = me.username ?? "";
    const { node, inputs } = accountForm(
        {
            email: { label: "account.email.label", type: "email", autocomplete: "email", value: me.email },
            username: {
                label: "account.username.label",
                autocomplete: "username",
                value: savedUsername,
                isOptional: !me.username,
            },
            displayName: { label: "account.name.label", autocomplete: "name", value: me.displayName },
            currentPassword: {
                label: "account.password.current",
                type: "password",
                autocomplete: "current-password",
                isOptional: true,
            },
        },
        { label: "account.save", className: SUBMIT_CLASS },
        async (fields) => {
            const body = {
                email: fields.email.value,
                username: fields.username.value || undefined,
                displayName: fields.displayName.value,
                currentPassword: fields.currentPassword.value,
            };
            await api("/api/me", { method: "PATCH", body: JSON.stringify(body) });
            onSaved();
        },
    );
    // Only a change of the sign-in details needs the password.
    const { email, username, currentPassword } = inputs;
    const syncPasswordField = (): void => {
        const isNeeded = email.value !== me.email || username.value !== savedUsername;
        currentPassword.required = isNeeded;
        currentPassword.closest("label")!.hidden = !isNeeded;
    };
    email.addEventListener("input", syncPasswordField);
    username.addEventListener("input", syncPasswordField);
    syncPasswordField();
    return node;
}

function passwordForm(me: Account, onSaved: () => void): HTMLElement {
    const { node } = accountForm(
        {
            currentPassword: {
                label: "account.password.current",
                type: "password",
                autocomplete: "current-password",
            },
            newPassword: { label: "account.password.new", type: "password", autocomplete: "new-password" },
            repeat: { label: "account.password.repeat", type: "password", autocomplete: "new-password" },
        },
        { label: "account.password.change", className: SUBMIT_CLASS },
        async ({ currentPassword, newPassword, repeat }) => {
            const body = {
                currentPassword: currentPassword.value,
                newPassword: repeatedPassword(newPassword, repeat),
            };
            await api("/api/me/password", { method: "POST", body: JSON.stringify(body) });
            onSaved();
        },
    );
    addAccountHint(node, me.username ?? me.email);
    return node;
}

function passkeySection(): HTMLElement {
    const node = document.createElement("div");
    node.className = "account-passkeys";
    const list = document.createElement("ul");
    list.className = "account-passkey-list";
    const status = paragraph("");
    status.setAttribute("role", "alert");
    status.hidden = true;
    const fail = (err: unknown): void => {
        status.textContent = accountErrorText(err);
        status.hidden = false;
    };
    const refresh = async (): Promise<void> => {
        const data = await api<PasskeyList>("/api/me/passkeys");
        const isAvailable = hasPasskeySupport() && data.rpId !== null;
        form.hidden = !isAvailable;
        unsupported.hidden = isAvailable;
        list.replaceChildren(
            ...data.passkeys.map((passkey) => {
                return passkeyRow(passkey, (opener) => {
                    void confirmDelete({
                        title: t("confirmDelete.passkey.title"),
                        subject: passkey.name || t("account.passkeys.unnamed"),
                        body: t("confirmDelete.passkey.body"),
                        confirmLabel: t("account.passkeys.remove"),
                        opener,
                    }).then((isConfirmed) => {
                        if (isConfirmed) removePasskey(data, passkey);
                    });
                });
            }),
        );
    };
    const removePasskey = (data: PasskeyList, passkey: PasskeyList["passkeys"][number]): void => {
        status.hidden = true;
        void api(`/api/me/passkeys/${passkey.id}`, { method: "DELETE" })
            .then(() => {
                const kept = data.passkeys.filter((item) => item !== passkey).map((item) => item.id);
                if (data.rpId) reportAcceptedPasskeys(data.rpId, data.userHandle, kept);
                return refresh();
            })
            .catch(fail);
    };
    const { node: form } = accountForm(
        {
            name: { label: "account.passkeys.name", autocomplete: "off", isOptional: true },
            currentPassword: {
                label: "account.password.current",
                type: "password",
                autocomplete: "current-password",
            },
        },
        { label: "account.passkeys.add", className: SUBMIT_CLASS },
        async ({ name, currentPassword }) => {
            await addPasskey(name.value, currentPassword.value);
            notify({ severity: "info", messageKey: "account.passkeys.added" });
            form.reset();
            await refresh();
        },
    );
    const unsupported = paragraph(t("account.passkeys.unsupported"));
    // Shown once the server says whether this address can have passkeys.
    form.hidden = true;
    unsupported.hidden = true;
    node.append(paragraph(t("account.passkeys.description")), list, status, form, unsupported);
    void refresh().catch(fail);
    return node;
}

function passkeyRow(passkey: PasskeyList["passkeys"][number], onRemove: (opener: HTMLElement) => void): HTMLElement {
    const row = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = passkey.name || t("account.passkeys.unnamed");
    const dates = [t("account.passkeys.created", { date: localDate(passkey.createdAt) })];
    if (passkey.lastUsedAt) dates.push(t("account.passkeys.used", { date: localDate(passkey.lastUsedAt) }));
    const detail = document.createElement("span");
    detail.textContent = dates.join(" · ");
    const text = document.createElement("div");
    text.append(name, detail);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = SECONDARY_CLASS;
    remove.textContent = t("account.passkeys.remove");
    remove.addEventListener("click", () => onRemove(remove));
    row.append(text, remove);
    return row;
}

/** formatDate() prints UTC fields, so the local calendar day is moved there first. */
function localDate(iso: string): string {
    const date = new Date(iso);
    return formatDate(new Date(date.getTime() - date.getTimezoneOffset() * 60_000), { year: true });
}

function section(title: I18nKey, body: HTMLElement): HTMLElement {
    const node = document.createElement("section");
    const heading = document.createElement("h4");
    heading.textContent = t(title);
    node.append(heading, body);
    return node;
}

function paragraph(value: string): HTMLElement {
    const node = document.createElement("p");
    node.textContent = value;
    return node;
}
