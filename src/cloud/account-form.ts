import { type I18nKey, t } from "../i18n/index.js";
import { ApiError } from "./api.js";

const ERROR_KEYS: Record<string, I18nKey> = {
    invalid_credentials: "account.error.invalidLogin",
    password_published: "account.error.passwordPublished",
    wrong_password: "account.error.wrongPassword",
    password_too_short: "account.error.passwordLength",
    password_too_long: "account.error.passwordLength",
    password_too_easy: "account.error.passwordTooEasy",
    password_unchanged: "account.error.passwordUnchanged",
    password_mismatch: "account.error.passwordMismatch",
    invalid_email: "account.error.invalidEmail",
    invalid_username: "account.error.invalidUsername",
    invalid_name: "account.error.invalidName",
    email_taken: "account.error.emailTaken",
    rate_limited: "account.error.tooManyAttempts",
    setup_done: "account.error.setupDone",
    passkey_cancelled: "account.error.passkeyCancelled",
    passkey_expired: "account.error.passkeyCancelled",
    passkey_exists: "account.error.passkeyExists",
    passkey_unknown: "account.error.passkeyUnknown",
    passkey_rejected: "account.error.passkeyFailed",
    passkeys_need_domain: "account.passkeys.unsupported",
    api_unreachable: "account.error.unreachable",
};

export interface AccountField {
    label: I18nKey;
    type?: "text" | "email" | "password";
    autocomplete: AutoFill;
    value?: string;
    isOptional?: boolean;
}

export interface AccountForm<Name extends string> {
    node: HTMLFormElement;
    inputs: Record<Name, HTMLInputElement>;
    /** Runs an action with the form's busy state and error line. */
    run: (action: () => Promise<void>) => void;
}

export function accountErrorText(err: unknown): string {
    const key = err instanceof ApiError ? ERROR_KEYS[err.code] : undefined;
    return t(key ?? "account.error.unknown");
}

/** Builds a labelled form that locks while it submits and shows failures in place. */
export function accountForm<Name extends string>(
    fields: Record<Name, AccountField>,
    submit: { label: I18nKey; className: string },
    onSubmit: (inputs: Record<Name, HTMLInputElement>) => Promise<void>,
): AccountForm<Name> {
    const node = document.createElement("form");
    const inputs = {} as Record<Name, HTMLInputElement>;
    for (const name of Object.keys(fields) as Name[]) {
        const field = fields[name];
        const input = document.createElement("input");
        input.name = name;
        input.type = field.type ?? "text";
        input.autocomplete = field.autocomplete;
        input.required = !field.isOptional;
        input.value = field.value ?? "";
        input.spellcheck = false;
        if (field.autocomplete === "username") input.autocapitalize = "none";
        const caption = document.createElement("span");
        caption.textContent = t(field.label);
        const label = document.createElement("label");
        label.append(caption, input);
        node.append(label);
        inputs[name] = input;
    }
    const note = document.createElement("p");
    note.className = "account-error";
    note.setAttribute("role", "alert");
    note.hidden = true;
    const button = document.createElement("button");
    button.type = "submit";
    button.className = submit.className;
    button.textContent = t(submit.label);
    node.append(note, button);

    let isBusy = false;
    const run = (action: () => Promise<void>): void => {
        if (isBusy) return;
        isBusy = true;
        note.hidden = true;
        node.setAttribute("aria-busy", "true");
        void action()
            .catch((err: unknown) => {
                note.textContent = accountErrorText(err);
                note.hidden = false;
            })
            .finally(() => {
                isBusy = false;
                node.removeAttribute("aria-busy");
            });
    };
    node.addEventListener("submit", (event) => {
        event.preventDefault();
        run(() => onSubmit(inputs));
    });
    return { node, inputs, run };
}

/** The new password from its two fields; throws when they differ. */
export function repeatedPassword(password: HTMLInputElement, repeat: HTMLInputElement): string {
    if (password.value !== repeat.value) throw new ApiError(0, "password_mismatch");
    return password.value;
}

/** Tells password managers which account the passwords in this form belong to. */
export function addAccountHint(form: HTMLFormElement, login: string): void {
    const input = document.createElement("input");
    input.type = "text";
    input.name = "username";
    input.autocomplete = "username";
    input.value = login;
    input.readOnly = true;
    input.hidden = true;
    form.prepend(input);
}
