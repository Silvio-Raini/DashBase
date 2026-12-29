import type { Page, Route } from "@playwright/test";

import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";

// The API is mocked here; server/src/account.test.ts covers its rules and the
// WebAuthn checks. These tests cover the screens and the browser's passkey calls.

const CREATED_AT = "2026-01-01T10:00:00.000Z";

interface Account {
    isSignedIn: boolean;
    isSetupRequired: boolean;
    email: string;
    username: string;
    passkeys: { id: string; name: string; createdAt: string; lastUsedAt: string | null }[];
    /** Bodies of the last request per "METHOD path". */
    sent: Record<string, Record<string, unknown>>;
}

async function mockAccount(page: Page, initial: Partial<Account>): Promise<Account> {
    const account: Account = {
        isSignedIn: false,
        isSetupRequired: false,
        email: "user@example.test",
        username: "driver",
        passkeys: [],
        sent: {},
        ...initial,
    };
    const challenge = Buffer.alloc(32, 7).toString("base64url");
    const creation = {
        challenge,
        rp: { id: "localhost", name: "DashBase" },
        user: { id: Buffer.from("user").toString("base64url"), name: "driver", displayName: "User" },
        algorithms: [-7, -257],
        timeout: 5000,
        excludeCredentials: [],
    };
    const answers: Record<string, (body: Record<string, unknown>) => unknown> = {
        "POST /api/auth/login": () => {
            account.isSignedIn = true;
        },
        "POST /api/auth/passkey/options": () => ({ challenge, rpId: "localhost", timeout: 5000 }),
        "POST /api/auth/passkey": () => {
            account.isSignedIn = true;
        },
        "POST /api/auth/logout": () => {
            account.isSignedIn = false;
        },
        "GET /api/setup": () => ({ isRequired: account.isSetupRequired }),
        "POST /api/setup": (body) => {
            account.email = String(body.email);
            account.username = String(body.username);
            account.isSetupRequired = false;
            account.isSignedIn = true;
            return { ok: true, passkey: creation };
        },
        "PATCH /api/me": (body) => {
            account.email = String(body.email);
            account.username = String(body.username);
        },
        "GET /api/me/passkeys": () => ({
            rpId: "localhost",
            userHandle: Buffer.from("user").toString("base64url"),
            passkeys: account.passkeys,
        }),
        "POST /api/me/passkeys/options": () => creation,
        "POST /api/me/passkeys": (body) => {
            account.passkeys = [
                { id: String(body.id), name: String(body.name), createdAt: CREATED_AT, lastUsedAt: null },
            ];
        },
        "GET /api/me/sessions": () => ({ sessions: [] }),
        "GET /api/me/settings": () => ({ document: {} }),
        "GET /api/me/summary": () => ({
            videos: 0,
            bytes: 0,
            trips: 0,
            favorites: 0,
            recent: [],
            uploaded: 0,
            pending: 0,
            processing: 0,
            failed: 0,
            durationSec: 0,
            averageDurationSec: null,
            distanceM: null,
            withGps: 0,
            playlists: 0,
        }),
        "GET /api/notifications": () => ({ notifications: [] }),
        "GET /api/assets": () => ({ assets: [] }),
        "GET /api/storage-path": () => ({ path: "/data", configured: true }),
        "GET /api/me": () => ({
            id: "user",
            email: account.email,
            username: account.username,
            displayName: "User",
            storageUsedBytes: 0,
        }),
    };
    await page.route("**/api/**", async (route: Route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const key = `${request.method()} ${pathname}`;
        if (account.isSetupRequired && pathname !== "/api/setup") {
            return route.fulfill({ status: 403, json: { error: "setup_required" } });
        }
        if (!account.isSignedIn && pathname !== "/api/setup" && !pathname.startsWith("/api/auth/")) {
            return route.fulfill({ status: 401, json: { error: "unauthorized" } });
        }
        const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
        account.sent[key] = body;
        return route.fulfill({ json: answers[key]?.(body) ?? { ok: true } });
    });
    return account;
}

// The start asks for the stored preferences, which need an account and a session.
test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of 40[13]/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function addAuthenticator(page: Page, isUserVerified = true): Promise<() => Promise<unknown>> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified,
            automaticPresenceSimulation: true,
        },
    });
    return () => cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });
}

async function createAccount(page: Page): Promise<void> {
    const form = page.locator("#dashbase-platform form.auth");
    await form.getByLabel("Email").fill("new@example.test");
    await form.getByLabel("Username").fill("driver");
    await form.getByLabel(/^New password/).fill("synthetic-pass");
    await form.getByLabel("Repeat the new password").fill("synthetic-pass");
    await form.getByRole("button", { name: "Create account" }).click();
}

for (const route of ["", "library", "login", "local", "s/synthetic-token"]) {
    test(`a new installation shows only the account form at "${route}"`, async ({ page }) => {
        await mockAccount(page, { isSetupRequired: true });
        await page.goto(route ? `/en/${route}` : "/en/");
        await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
        // The top bar keeps the theme and language, which help to read the form.
        await expect(page.locator("#dashbase-platform").getByRole("button")).toHaveText(["Create account"]);
        await expect(page.locator("#settings-btn")).toBeHidden();
        await expect(page.locator(".dashbase-topnav")).toHaveCount(0);
        await expect(page.locator("#dashbase-public, #landing")).toHaveCount(0);
    });
}

test("the first visitor creates the account and is asked for a passkey at once", async ({ page }) => {
    await addAuthenticator(page);
    const account = await mockAccount(page, { isSetupRequired: true });
    await page.goto("/en/");
    const form = page.locator("#dashbase-platform form.auth");
    await form.getByLabel("Email").fill("new@example.test");
    await page.evaluate(() => {
        history.pushState(null, "", "/en/library");
        dispatchEvent(new Event("dashbase:navigate"));
    });
    await expect(form.getByLabel("Email")).toHaveValue("new@example.test");
    await form.getByLabel("Username").fill("driver");
    await form.getByLabel(/^New password/).fill("synthetic-pass");
    await form.getByLabel("Repeat the new password").fill("synthetic-other");
    await form.getByRole("button", { name: "Create account" }).click();
    await expect(form.getByRole("alert")).toHaveText("The two passwords don’t match.");
    expect(account.sent["POST /api/setup"]).toBeUndefined();

    await createAccount(page);
    await expect(page).toHaveURL(/\/en\/dashboard$/);
    await expect(page.locator("#dashbase-platform .page")).toBeVisible();
    await expect(page.locator("#settings-btn")).toBeVisible();
    expect(account.sent["POST /api/setup"]).toEqual({
        email: "new@example.test",
        username: "driver",
        password: "synthetic-pass",
    });
    expect(account.passkeys).toHaveLength(1);
});

test("a refused passkey prompt can be repeated or skipped", async ({ page }) => {
    const verifyUser = await addAuthenticator(page, false);
    const account = await mockAccount(page, { isSetupRequired: true });
    await page.goto("/en/");
    await createAccount(page);
    const card = page.locator("#dashbase-platform section.auth");
    await expect(card.getByRole("alert")).toContainText("Try again", { timeout: 10_000 });
    await expect(card.getByRole("button", { name: "Continue without a passkey" })).toBeEnabled();
    await verifyUser();
    await card.getByRole("button", { name: "Add passkey" }).click();
    await expect(page).toHaveURL(/\/en\/dashboard$/);
    expect(account.sent["POST /api/me/passkeys/options"]).toEqual({ currentPassword: "synthetic-pass" });
    expect(account.passkeys).toHaveLength(1);
});

test("settings ask for the password only when the sign-in details change", async ({ page }) => {
    const account = await mockAccount(page, { isSignedIn: true });
    await page.goto("/en/dashboard");
    await page.locator("#settings-btn").click();
    const profile = page.locator(".account-panel > form");
    await expect(profile.getByLabel("Email")).toHaveValue("user@example.test");
    await expect(profile.getByLabel("Current password")).toBeHidden();

    await profile.getByLabel("Username").fill("traveller");
    await profile.getByLabel("Current password").fill("synthetic-pass");
    await profile.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#toast-container")).toContainText("Account saved");
    await expect(profile.getByLabel("Username")).toHaveValue("traveller");
    await expect(profile.getByLabel("Current password")).toBeHidden();
    expect(account.sent["PATCH /api/me"]).toMatchObject({ username: "traveller", currentPassword: "synthetic-pass" });
});

test("a passkey added in settings signs in without a username", async ({ page }) => {
    await addAuthenticator(page);
    const account = await mockAccount(page, { isSignedIn: true });
    await page.goto("/en/dashboard");
    await page.locator("#settings-btn").click();
    const passkeys = page.locator(".account-passkeys");
    await passkeys.getByLabel("Name, optional").fill("Laptop");
    await passkeys.getByLabel("Current password").fill("synthetic-pass");
    await passkeys.getByRole("button", { name: "Add passkey" }).click();
    await expect(passkeys.getByRole("listitem")).toContainText("Laptop");
    expect(account.sent["POST /api/me/passkeys"]).toMatchObject({ name: "Laptop", publicKeyAlgorithm: -7 });

    await page.locator("#settings-account-body").getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page).toHaveURL(/\/en\/dashboard$/);
    expect(account.sent["POST /api/auth/passkey"]).toMatchObject({
        id: account.passkeys[0]!.id,
        userHandle: Buffer.from("user").toString("base64url"),
    });
});
