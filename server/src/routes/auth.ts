import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { hashPassword, hashToken, randomToken, verifyPassword } from "../crypto.js";
import type { Deps } from "../deps.js";
import { clientIp, jsonError, rateLimit, sessionCookie } from "../http.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function registerAuth(app: Hono, deps: Deps): void {
    app.post("/api/auth/register", async (c) => {
        if (!allow(c, deps, "register")) return jsonError(c, 429, "rate_limited");
        const body = await readBody(c);
        const email = stringField(body, "email").toLowerCase();
        const password = stringField(body, "password");
        const displayName = stringField(body, "displayName").slice(0, 80);
        if (!EMAIL.test(email) || email.length > 320) return jsonError(c, 400, "invalid_email");
        if (password.length < 10 || password.length > 200) return jsonError(c, 400, "weak_password");
        const now = deps.now().toISOString();
        try {
            const user = await deps.store.insertUser({
                id: randomUUID(),
                email,
                passwordHash: await hashPassword(password),
                displayName,
                createdAt: now,
            });
            const token = randomToken();
            const expires = new Date(deps.now().getTime() + 1000 * 60 * 60 * 24).toISOString();
            await deps.store.insertEmailToken({
                id: randomUUID(),
                userId: user.id,
                purpose: "verify",
                tokenHash: hashToken(token),
                expiresAt: expires,
            });
            const verificationUrl = `${deps.env.publicOrigin}/cloud.html#/verify?token=${encodeURIComponent(token)}`;
            await deps.mailer.send({
                to: email,
                subject: "DashBase email verification",
                text: `Open this link to verify the address:\n${verificationUrl}\n`,
            });
            return c.json({
                ok: true,
                delivery: deps.env.mailDir ? "file" : "log",
                verificationUrl: deps.env.exposeDevTokens ? verificationUrl : undefined,
            });
        } catch (err) {
            if (err instanceof Error && err.message === "email_taken") return jsonError(c, 409, "email_taken");
            throw err;
        }
    });

    app.post("/api/auth/verify", async (c) => {
        const body = await readBody(c);
        const token = stringField(body, "token");
        if (!token) return jsonError(c, 400, "invalid_token");
        const taken = await deps.store.takeEmailToken(hashToken(token), "verify", deps.now().toISOString());
        if (!taken) return jsonError(c, 400, "invalid_token");
        await deps.store.markUserVerified(taken.userId, deps.now().toISOString());
        return c.json({ ok: true });
    });

    app.post("/api/auth/login", async (c) => {
        if (!allow(c, deps, "login")) return jsonError(c, 429, "rate_limited");
        const body = await readBody(c);
        const email = stringField(body, "email").toLowerCase();
        const password = stringField(body, "password");
        const user = await deps.store.findUserByEmail(email);
        if (!user || !(await verifyPassword(password, user.passwordHash)))
            return jsonError(c, 401, "invalid_credentials");
        if (!user.emailVerifiedAt) return jsonError(c, 403, "email_not_verified");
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
        return c.json({ id: user.id, email: user.email, displayName: user.displayName });
    });

    app.post("/api/auth/logout", async (c) => {
        const token = readSession(c);
        if (token) {
            const session = await deps.store.findSessionByHash(hashToken(token));
            if (session) await deps.store.revokeSession(session.userId, session.id, deps.now().toISOString());
        }
        c.header("Set-Cookie", sessionCookie("", deps.env, 0));
        return c.json({ ok: true });
    });

    app.post("/api/auth/forgot", async (c) => {
        if (!allow(c, deps, "forgot")) return jsonError(c, 429, "rate_limited");
        const body = await readBody(c);
        const email = stringField(body, "email").toLowerCase();
        const user = await deps.store.findUserByEmail(email);
        if (user) {
            const token = randomToken();
            await deps.store.insertEmailToken({
                id: randomUUID(),
                userId: user.id,
                purpose: "reset",
                tokenHash: hashToken(token),
                expiresAt: new Date(deps.now().getTime() + 1000 * 60 * 30).toISOString(),
            });
            const resetUrl = `${deps.env.publicOrigin}/cloud.html#/reset?token=${encodeURIComponent(token)}`;
            await deps.mailer.send({
                to: email,
                subject: "DashBase password reset",
                text: `Open this link to choose a new password:\n${resetUrl}\n`,
            });
            if (deps.env.exposeDevTokens) return c.json({ ok: true, resetUrl });
        }
        return c.json({ ok: true });
    });

    app.post("/api/auth/reset", async (c) => {
        const body = await readBody(c);
        const token = stringField(body, "token");
        const password = stringField(body, "password");
        if (password.length < 10 || password.length > 200) return jsonError(c, 400, "weak_password");
        const taken = await deps.store.takeEmailToken(hashToken(token), "reset", deps.now().toISOString());
        if (!taken) return jsonError(c, 400, "invalid_token");
        await deps.store.updateUserPassword(taken.userId, await hashPassword(password));
        return c.json({ ok: true });
    });
}

function allow(c: { req: { header: (name: string) => string | undefined } }, deps: Deps, name: string): boolean {
    const ip =
        c.req.header("x-forwarded-for") && deps.env.trustProxy
            ? c.req.header("x-forwarded-for")!.split(",")[0]!.trim()
            : "local";
    return rateLimit(`${name}:${ip}`, 10, 60_000, deps.now().getTime());
}

function readSession(c: { req: { header: (name: string) => string | undefined } }): string | null {
    const header = c.req.header("cookie");
    if (!header) return null;
    for (const part of header.split(";")) {
        const trimmed = part.trim();
        if (!trimmed.startsWith("dashbase_session=")) continue;
        return decodeURIComponent(trimmed.slice("dashbase_session=".length));
    }
    return null;
}

async function readBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
    const body = await c.req.json().catch(() => null);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

function stringField(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    return typeof value === "string" ? value.trim() : "";
}

export { readSession };
