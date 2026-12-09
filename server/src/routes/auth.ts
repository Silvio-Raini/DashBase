import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { hashToken, randomToken } from "../crypto.js";
import type { Deps } from "../deps.js";
import { clientIp, jsonError, rateLimit, sessionCookie } from "../http.js";

export function registerAuth(app: Hono, deps: Deps): void {
    app.post("/api/auth/login", async (c) => {
        if (!allow(c, deps, "login")) return jsonError(c, 429, "rate_limited");
        const body = await readBody(c);
        const email = stringField(body, "email").toLowerCase();
        const password = stringField(body, "password");
        if (email !== deps.env.adminEmail || password !== deps.env.adminPassword) {
            return jsonError(c, 401, "invalid_credentials");
        }
        const user = await deps.store.findUserByEmail(deps.env.adminEmail);
        if (!user) return jsonError(c, 503, "admin_not_ready");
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
