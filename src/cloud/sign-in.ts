import { t } from "../i18n/index.js";
import { accountForm } from "./account-form.js";
import { api } from "./api.js";
import { hasPasskeySupport, signInWithPasskey } from "./passkeys.js";

/** Sign-in card for `#/login` and for private routes without a session. */
export function createSignInForm(onSignedIn: () => void): HTMLElement {
    const form = accountForm(
        {
            login: { label: "account.login.label", autocomplete: "username" },
            password: { label: "account.password.label", type: "password", autocomplete: "current-password" },
        },
        { label: "account.signIn", className: "dc-btn dc-btn--primary" },
        async ({ login, password }) => {
            await api("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ login: login.value, password: password.value }),
            });
            onSignedIn();
        },
    );
    form.node.classList.add("auth");
    form.node.prepend(heading(t("account.signIn")));
    if (hasPasskeySupport()) {
        const passkey = document.createElement("button");
        passkey.type = "button";
        passkey.className = "dc-btn dc-btn--secondary";
        passkey.textContent = t("account.signIn.passkey");
        passkey.addEventListener("click", () => {
            form.run(async () => {
                await signInWithPasskey();
                onSignedIn();
            });
        });
        form.node.append(passkey);
    }
    return form.node;
}

function heading(value: string): HTMLElement {
    const node = document.createElement("h1");
    node.textContent = value;
    return node;
}
