import { Hono } from "hono";
import type { Deps } from "./deps.js";
import { hashToken } from "./crypto.js";
import { readCookie, sameOrigin } from "./http.js";
import { registerAuth } from "./routes/auth.js";
import { registerLibrary } from "./routes/library.js";
import { registerPublicGallery } from "./routes/public-gallery.js";
import { registerOwnerShares, registerPublicShares } from "./routes/shares.js";

export function createApp(deps: Deps): Hono {
    const app = new Hono();
    app.onError((err, c) => {
        console.error("request failed", err instanceof Error ? err.message : "error");
        return c.json({ error: "server_error" }, 500);
    });
    app.use("*", async (c, next) => {
        c.header("x-content-type-options", "nosniff");
        c.header("referrer-policy", "no-referrer");
        c.header("x-robots-tag", "noindex, nofollow");
        if (!sameOrigin(c, deps.env)) {
            return c.json(
                {
                    error: "bad_origin",
                    // Helps Coolify setup: Origin must equal DASHBASE_PUBLIC_ORIGIN exactly.
                    expected: deps.env.publicOrigin,
                    received: c.req.header("origin") ?? null,
                },
                403,
            );
        }
        await next();
    });
    app.get("/api/health", async (c) => c.json({ ok: true, service: "dashbase" }));
    app.get("/health", async (c) => c.json({ ok: true, service: "dashbase" }));
    registerAuth(app, deps);
    registerPublicShares(app, deps);
    registerPublicGallery(app, deps);
    app.use("/api/*", async (c, next) => {
        const path = c.req.path;
        if (path.startsWith("/api/auth") || path.startsWith("/api/public") || path === "/api/health") return next();
        const token = readCookie(c.req.header("cookie"), "dashbase_session");
        if (!token) return c.json({ error: "unauthenticated" }, 401);
        const session = await deps.store.findSessionByHash(hashToken(token));
        const now = deps.now().toISOString();
        if (!session || session.revokedAt || session.expiresAt <= now) return c.json({ error: "unauthenticated" }, 401);
        const user = await deps.store.findUserById(session.userId);
        if (!user) return c.json({ error: "unauthenticated" }, 401);
        if (Date.parse(session.lastSeenAt) < deps.now().getTime() - 60_000) {
            await deps.store.touchSession(session.id, now);
        }
        c.set("userId", user.id);
        c.set("sessionId", session.id);
        await next();
    });
    registerLibrary(app, deps);
    registerOwnerShares(app, deps);
    return app;
}

declare module "hono" {
    interface ContextVariableMap {
        userId: string;
        sessionId: string;
    }
}
