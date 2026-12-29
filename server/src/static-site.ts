import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { appDocumentFile, isAppDocumentPath } from "./app-paths.js";
import type { Store } from "./store/types.js";

/**
 * Serves the Vite `dist/` tree next to the API (same origin).
 * Mirrors docker/nginx.conf: extension-less HTML, COOP/COEP, cache rules.
 */
export function mountStaticSite(app: Hono, root: string, store: Pick<Store, "findOperator">): void {
    // Absolute roots are fine; relative roots resolve from process.cwd().
    const resolved = path.isAbsolute(root) ? root : path.resolve(root);

    app.use("*", async (c, next) => {
        await next();
        if (c.req.path.startsWith("/api")) return;
        c.header("Cross-Origin-Opener-Policy", "same-origin");
        c.header("Cross-Origin-Embedder-Policy", "require-corp");
        if (c.req.path === "/sw.js") {
            // A CDN may raise a short max-age (Cloudflare's Browser Cache TTL
            // does), so the retirement worker must not be stored at all.
            c.header("Cache-Control", "no-store");
        } else if (c.req.path.startsWith("/assets/")) {
            c.header("Cache-Control", "public, max-age=31536000, immutable");
        } else if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
            // The app shell always comes from the network, so a new build
            // reaches the next page load.
            c.header("Cache-Control", "no-store");
        }
    });

    // Until the first visitor has created the account, every page leads to it.
    let hasOperator = false;
    app.use("*", async (c, next) => {
        const isPage = [".html", ""].includes(path.extname(c.req.path)) && !isAppDocumentPath(c.req.path);
        if (isPage && !c.req.path.startsWith("/api")) {
            hasOperator ||= (await store.findOperator()) !== null;
            if (!hasOperator) return c.redirect("/");
        }
        return next();
    });

    app.use(
        "/*",
        serveStatic({
            root: resolved,
            rewriteRequestPath: (requestPath) => {
                const cleaned = (requestPath.split("?")[0] ?? requestPath) || "/";
                const appFile = appDocumentFile(cleaned);
                if (appFile) return appFile;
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
