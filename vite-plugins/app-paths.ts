// Dev and preview have no file at /de/library. Rewrite those requests to the
// locale shell (preview) or the source index.html (dev), keeping the address.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { appDocumentFile } from "../src/cloud/app-paths.js";

export function appPathsPlugin(): Plugin {
    const rewrite = (url: string | undefined, preview: boolean): string | undefined => {
        if (!url) return url;
        const cut = url.indexOf("?");
        const pathname = cut >= 0 ? url.slice(0, cut) : url;
        const query = cut >= 0 ? url.slice(cut) : "";
        const file = appDocumentFile(pathname);
        if (!file) return url;
        if (!preview) return `/index.html${query}`;
        const onDisk = resolve(process.cwd(), "dist", file.slice(1));
        if (!existsSync(onDisk) && file !== "/index.html") return url;
        return `${file}${query}`;
    };

    return {
        name: "dashbase-app-paths",
        configureServer(server) {
            server.middlewares.use((req, _res, next) => {
                req.url = rewrite(req.url, false);
                next();
            });
        },
        configurePreviewServer(server) {
            server.middlewares.use((req, _res, next) => {
                req.url = rewrite(req.url, true);
                next();
            });
        },
    };
}
