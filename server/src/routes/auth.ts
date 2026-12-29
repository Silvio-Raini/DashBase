import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import { isEmail, isPublishedPassword, isUsername, passwordProblem } from "../account-rules.js";
import { hashPassword, hashToken, randomToken, verifyPassword } from "../crypto.js";
import type { Deps } from "../deps.js";
import {
    allowAttempt,
    clientIp,
    jsonError,
    rawStringField,
    readBody,
    readCookie,
    sessionCookie,
    stringField,
} from "../http.js";
import type { UserRow } from "../store/types.js";
import { challengeOf, PasskeyError, relyingParty, verifyAssertion } from "../webauthn.js";
import { conflict, PASSKEY_TIMEOUT_MS, passkeyOptions, userHandle } from "./account.js";

export function registerAuth(app: Hono, deps: Deps): void {
    // Checked for unknown logins too, so the response time does not reveal them.
    const decoyHash = hashPassword(randomToken());

    app.get("/api/setup", async (c) => c.json({ isRequired: (await deps.store.findOperator()) === null }));

    // The first visitor chooses the account. The store refuses a second one,
    // also when two visitors submit at the same time.
    app.post("/api/setup", async (c) => {
        if (await deps.store.findOperator()) return jsonError(c, 409, "setup_done");
        if (!allowAttempt(c, deps, "setup")) return jsonError(c, 429, "rate_limited");
        const body = await readBody(c);
        const email = stringField(body, "email").toLowerCase();
        const username = stringField(body, "username").toLowerCase();
        const password = rawStringField(body, "password");
        if (!isEmail(email)) return jsonError(c, 400, "invalid_email");
        if (!isUsername(username)) return jsonError(c, 400, "invalid_username");
        const problem = passwordProblem(password, { email, username });
        if (problem) return jsonError(c, 400, problem);
        let user: UserRow;
        try {
            user = await deps.store.insertUser({
                id: randomUUID(),
                email,
                username,
                isOperator: true,
                passwordHash: await hashPassword(password),
                displayName: username,
                createdAt: deps.now().toISOString(),
            });
        } catch (err) {
            return conflict(c, err);
        }
        await startSession(c, deps, user);
        // Sent along so the browser can offer a passkey right away.
        const party = relyingParty(deps.env.publicOrigin);
        return c.json({ ok: true, passkey: party && (await passkeyOptions(deps, user, party)) });
    });

    app.post("/api/auth/login", async (c) => {
        if (!allowAttempt(c, deps, "login")) return jsonError(c, 429, "rate_limited");
        const body = await readBody(c);
        const password = rawStringField(body, "password");
        if (isPublishedPassword(password)) return jsonError(c, 401, "password_published");
        const login = stringField(body, "login").toLowerCase();
        const operator = await deps.store.findOperator();
        const user = operator && [operator.email, operator.username].includes(login) ? operator : null;
        const isKnown = await verifyPassword(password, user?.passwordHash ?? (await decoyHash));
        if (!user || !isKnown) return jsonError(c, 401, "invalid_credentials");
        await startSession(c, deps, user);
        return c.json({ ok: true });
    });

    app.post("/api/auth/passkey/options", async (c) => {
        if (!allowAttempt(c, deps, "passkey-options")) return jsonError(c, 429, "rate_limited");
        const party = relyingParty(deps.env.publicOrigin);
        if (!party) return jsonError(c, 409, "passkeys_need_domain");
        const challenge = randomToken();
        const now = deps.now();
        await deps.store.insertPasskeyChallenge(
            {
                challengeHash: hashToken(challenge),
                purpose: "login",
                userId: null,
                expiresAt: new Date(now.getTime() + PASSKEY_TIMEOUT_MS).toISOString(),
            },
            now.toISOString(),
        );
        return c.json({ challenge, rpId: party.id, timeout: PASSKEY_TIMEOUT_MS });
    });

    app.post("/api/auth/passkey", async (c) => {
        if (!allowAttempt(c, deps, "passkey")) return jsonError(c, 429, "rate_limited");
        const party = relyingParty(deps.env.publicOrigin);
        if (!party) return jsonError(c, 409, "passkeys_need_domain");
        const body = await readBody(c);
        const response = {
            clientDataJSON: stringField(body, "clientDataJSON"),
            authenticatorData: stringField(body, "authenticatorData"),
            signature: stringField(body, "signature"),
        };
        const now = deps.now().toISOString();
        try {
            const hash = hashToken(challengeOf(response.clientDataJSON));
            if (!(await deps.store.takePasskeyChallenge(hash, "login", now))) {
                return jsonError(c, 400, "passkey_expired");
            }
            const passkey = await deps.store.findPasskey(stringField(body, "id"));
            const user = passkey && (await deps.store.findUserById(passkey.userId));
            if (!passkey || !user) return jsonError(c, 401, "passkey_unknown");
            if (stringField(body, "userHandle") !== userHandle(user.id)) return jsonError(c, 401, "passkey_unknown");
            const { signCount } = verifyAssertion(response, passkey, party);
            await deps.store.markPasskeyUsed(passkey.id, signCount, now);
            await startSession(c, deps, user);
            return c.json({ ok: true });
        } catch (err) {
            if (err instanceof PasskeyError) return jsonError(c, 401, "passkey_rejected");
            throw err;
        }
    });

    app.post("/api/auth/logout", async (c) => {
        const token = readCookie(c.req.header("cookie"), "dashbase_session");
        if (token) {
            const session = await deps.store.findSessionByHash(hashToken(token));
            if (session) await deps.store.revokeSession(session.userId, session.id, deps.now().toISOString());
        }
        c.header("Set-Cookie", sessionCookie("", deps.env, 0));
        return c.json({ ok: true });
    });
}

async function startSession(c: Context, deps: Deps, user: UserRow): Promise<void> {
    const token = randomToken();
    const now = deps.now();
    await deps.store.insertSession({
        id: randomUUID(),
        userId: user.id,
        tokenHash: hashToken(token),
        userAgent: c.req.header("user-agent")?.slice(0, 300) ?? null,
        ip: clientIp(c, deps.env),
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + deps.env.sessionTtlSec * 1000).toISOString(),
        revokedAt: null,
    });
    c.header("Set-Cookie", sessionCookie(token, deps.env));
}
