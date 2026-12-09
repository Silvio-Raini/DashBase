import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";

/**
 * Serves the Vite `dist/` tree next to the API (same origin for Coolify).
 * Mirrors docker/nginx.conf: extension-less HTML, COOP/COEP, cache rules.
 */
export function mountStaticSite(app: Hono, root: string): void {
    // Absolute roots are fine; relative roots resolve from process.cwd().
    const resolved = path.isAbsolute(root) ? root : path.resolve(root);

    app.use("*", async (c, next) => {
        await next();
        if (c.req.path.startsWith("/api")) return;
        c.header("Cross-Origin-Opener-Policy", "same-origin");
        c.header("Cross-Origin-Embedder-Policy", "require-corp");
        if (c.req.path === "/sw.js") {
            c.header("Cache-Control", "max-age=0, must-revalidate");
        } else if (c.req.path.startsWith("/assets/")) {
            c.header("Cache-Control", "public, max-age=31536000, immutable");
        }
    });

    app.use(
        "/*",
        serveStatic({
            root: resolved,
            rewriteRequestPath: (requestPath) => {
                const cleaned = (requestPath.split("?")[0] ?? requestPath) || "/";
                if (cleaned === "/") return "/index.html";
                if (cleaned.endsWith("/")) return `${cleaned}index.html`;
                if (path.extname(cleaned) !== "") return cleaned;
                return `${cleaned}.html`;
            },
        }),
    );

    app.notFound(async (c) => {
        if (c.req.path.startsWith("/api")) return c.json({ error: "not_found" }, 404);
        try {
            const body = await readFile(path.join(resolved, "404.html"), "utf8");
            return c.html(body, 404);
        } catch {
            return c.text("not found", 404);
        }
    });
}
