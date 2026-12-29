import type { Context, Hono } from "hono";
import { isEmail, isUsername, passwordProblem } from "../account-rules.js";
import { hashPassword, hashToken, randomToken, verifyPassword } from "../crypto.js";
import type { Deps } from "../deps.js";
import { allowAttempt, jsonError, rawStringField, readBody, stringField } from "../http.js";
import type { UserPatch, UserRow } from "../store/types.js";
import {
    challengeOf,
    PASSKEY_ALGORITHMS,
    PasskeyError,
    type RelyingParty,
    relyingParty,
    verifyRegistration,
} from "../webauthn.js";

/** How long one passkey prompt may stay open. */
export const PASSKEY_TIMEOUT_MS = 5 * 60_000;

/** Account routes behind the session check in app.ts. */
export function registerAccount(app: Hono, deps: Deps): void {
    app.patch("/api/me", async (c) => {
        const user = await currentUser(c, deps);
        const body = await readBody(c);
        const patch: UserPatch = {};
        if ("displayName" in body) {
            patch.displayName = stringField(body, "displayName").slice(0, 80);
            if (!patch.displayName) return jsonError(c, 400, "invalid_name");
        }
        if ("email" in body) {
            const email = stringField(body, "email").toLowerCase();
            if (!isEmail(email)) return jsonError(c, 400, "invalid_email");
            if (email !== user.email) patch.email = email;
        }
        if ("username" in body) {
            const username = stringField(body, "username").toLowerCase();
            if (!isUsername(username)) return jsonError(c, 400, "invalid_username");
            if (username !== user.username) patch.username = username;
        }
        if (patch.email !== undefined || patch.username !== undefined) {
            const denied = await denyWithoutPassword(c, deps, user, body);
            if (denied) return denied;
        }
        try {
            await deps.store.updateUser(user.id, patch);
        } catch (err) {
            return conflict(c, err);
        }
        return c.json({ ok: true });
    });

    app.post("/api/me/password", async (c) => {
        const user = await currentUser(c, deps);
        const body = await readBody(c);
        const denied = await denyWithoutPassword(c, deps, user, body);
        if (denied) return denied;
        const password = rawStringField(body, "newPassword");
        const problem = await newPasswordProblem(password, user);
        if (problem) return jsonError(c, 400, problem);
        await deps.store.updateUser(user.id, { passwordHash: await hashPassword(password) });
        await deps.store.revokeOtherSessions(user.id, c.get("sessionId"), deps.now().toISOString());
        return c.json({ ok: true });
    });

    app.get("/api/me/passkeys", async (c) => {
        const rows = await deps.store.listPasskeys(c.get("userId"));
        return c.json({
            rpId: relyingParty(deps.env.publicOrigin)?.id ?? null,
            userHandle: userHandle(c.get("userId")),
            passkeys: rows.map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt })),
        });
    });

    app.post("/api/me/passkeys/options", async (c) => {
        const party = relyingParty(deps.env.publicOrigin);
        if (!party) return jsonError(c, 409, "passkeys_need_domain");
        const user = await currentUser(c, deps);
        const denied = await denyWithoutPassword(c, deps, user, await readBody(c));
        if (denied) return denied;
        return c.json(await passkeyOptions(deps, user, party));
    });

    app.post("/api/me/passkeys", async (c) => {
        const party = relyingParty(deps.env.publicOrigin);
        if (!party) return jsonError(c, 409, "passkeys_need_domain");
        const body = await readBody(c);
        const response = {
            id: stringField(body, "id"),
            clientDataJSON: stringField(body, "clientDataJSON"),
            authenticatorData: stringField(body, "authenticatorData"),
            publicKey: stringField(body, "publicKey"),
            publicKeyAlgorithm: Number(body.publicKeyAlgorithm),
        };
        const now = deps.now().toISOString();
        const owner = c.get("userId");
        try {
            const hash = hashToken(challengeOf(response.clientDataJSON));
            const challenge = await deps.store.takePasskeyChallenge(hash, "register", now);
            if (challenge?.userId !== owner) return jsonError(c, 400, "passkey_expired");
            const credential = verifyRegistration(response, party);
            const isNew = await deps.store.insertPasskey({
                id: response.id,
                userId: owner,
                name: stringField(body, "name").slice(0, 80),
                ...credential,
                transports: transportsOf(body.transports),
                createdAt: now,
                lastUsedAt: null,
            });
            return isNew ? c.json({ ok: true }) : jsonError(c, 409, "passkey_exists");
        } catch (err) {
            if (err instanceof PasskeyError) return jsonError(c, 400, "passkey_rejected");
            throw err;
        }
    });

    app.delete("/api/me/passkeys/:id", async (c) => {
        const isGone = await deps.store.deletePasskey(c.get("userId"), c.req.param("id"));
        return isGone ? c.json({ ok: true }) : jsonError(c, 404, "not_found");
    });
}

/** Options for creating a passkey, with a fresh challenge that only this account can answer. */
export async function passkeyOptions(deps: Deps, user: UserRow, party: RelyingParty) {
    const challenge = randomToken();
    const now = deps.now();
    await deps.store.insertPasskeyChallenge(
        {
            challengeHash: hashToken(challenge),
            purpose: "register",
            userId: user.id,
            expiresAt: new Date(now.getTime() + PASSKEY_TIMEOUT_MS).toISOString(),
        },
        now.toISOString(),
    );
    const existing = await deps.store.listPasskeys(user.id);
    return {
        challenge,
        rp: { id: party.id, name: "DashBase" },
        // The handle is stored on the authenticator, so it must not hold personal data.
        user: { id: userHandle(user.id), name: user.email, displayName: user.displayName || user.email },
        algorithms: PASSKEY_ALGORITHMS,
        timeout: PASSKEY_TIMEOUT_MS,
        excludeCredentials: existing.map(({ id, transports }) => ({ id, transports })),
    };
}

/** WebAuthn user handle of an account, base64url. */
export function userHandle(userId: string): string {
    return Buffer.from(userId.replaceAll("-", ""), "hex").toString("base64url");
}

async function currentUser(c: Context, deps: Deps): Promise<UserRow> {
    const user = await deps.store.findUserById(c.get("userId"));
    if (!user) throw new Error("session user is gone");
    return user;
}

/** An open session is not enough to change how the account is signed in to. */
async function denyWithoutPassword(c: Context, deps: Deps, user: UserRow, body: Record<string, unknown>) {
    if (!allowAttempt(c, deps, "password")) return jsonError(c, 429, "rate_limited");
    const isKnown = await verifyPassword(rawStringField(body, "currentPassword"), user.passwordHash);
    return isKnown ? null : jsonError(c, 403, "wrong_password");
}

async function newPasswordProblem(password: string, user: UserRow): Promise<string | null> {
    const problem = passwordProblem(password, { email: user.email, username: user.username ?? "" });
    if (problem) return problem;
    return (await verifyPassword(password, user.passwordHash)) ? "password_unchanged" : null;
}

/** Answers a store write that broke a rule for accounts; rethrows anything else. */
export function conflict(c: Context, err: unknown) {
    const code = err instanceof Error ? err.message : "";
    if (code === "email_taken" || code === "setup_done") return jsonError(c, 409, code);
    throw err;
}

function transportsOf(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && /^[a-z-]{1,20}$/.test(item)).slice(0, 8);
}
