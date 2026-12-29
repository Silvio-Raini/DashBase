const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Without "@", so a username can never equal an email.
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,39}$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 256;
/** Printed in the setup guides of earlier releases, so anyone can know them. */
const PUBLISHED_PASSWORDS = ["changeme-admin", "dashbase"];

export function isEmail(value: string): boolean {
    return value.length <= 320 && EMAIL.test(value);
}

export function isUsername(value: string): boolean {
    return USERNAME.test(value);
}

export function isPublishedPassword(password: string): boolean {
    return PUBLISHED_PASSWORDS.includes(password);
}

/** Error code for a password that must not be saved, or null when it is fine. */
export function passwordProblem(password: string, account: { email: string; username: string }): string | null {
    if (password.length < PASSWORD_MIN) return "password_too_short";
    if (password.length > PASSWORD_MAX) return "password_too_long";
    const value = password.trim().toLowerCase();
    if (!value || [...PUBLISHED_PASSWORDS, account.email, account.username].includes(value)) return "password_too_easy";
    return null;
}
