import type { Plugin } from "vite";

/**
 * Keeps the parts of index.html that the hosted build shows. `local-only` blocks open recordings
 * from the device: the portable build keeps them, the hosted build has them only for browser tests.
 */
export function editionMarkup(html: string, hasLocalFiles: boolean): string {
    const hosted = html
        .replace(/<!-- portable-only:start -->[\s\S]*?<!-- portable-only:end -->/g, "")
        .replace(/<!-- web-only:(?:start|end) -->/g, "");
    return hasLocalFiles
        ? hosted.replace(/<!-- local-only:(?:start|end) -->/g, "")
        : hosted.replace(/<!-- local-only:start -->[\s\S]*?<!-- local-only:end -->/g, "");
}

export function editionMarkupPlugin(options: { hasLocalFiles: boolean }): Plugin {
    return {
        name: "everydashcam-edition-markup",
        transformIndexHtml: {
            order: "pre",
            handler: (html) => editionMarkup(html, options.hasLocalFiles),
        },
    };
}
