import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { presetLocalStorage } from "../e2e/_fixtures.js";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
    server = await createServer({
        configFile: resolve("vite.config.ts"),
        envFile: false,
        logLevel: "silent",
        server: { host: "127.0.0.1", port: 0 },
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("development server has no local address");
    origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
    await server?.close();
});

for (const mobile of [false, true]) {
    test.describe(mobile ? "touch screen" : "desktop", () => {
        test.use({ hasTouch: mobile, isMobile: mobile, viewport: { width: mobile ? 390 : 1440, height: 900 } });

        test("keeps the offline entry out of an installed app", async ({ page }, info) => {
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            page.on("console", (message) => {
                if (message.type() === "error") errors.push(message.text());
            });
            await page.route(/^https?:/, (route) =>
                route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
            );
            await presetLocalStorage(page, { theme: mobile ? "dark" : "light" });
            await page.addInitScript(() => {
                const matchMedia = window.matchMedia.bind(window);
                window.matchMedia = (query) => {
                    const result = matchMedia(query);
                    if (query === "(display-mode: standalone)") {
                        Object.defineProperty(result, "matches", { value: true });
                    }
                    return result;
                };
            });
            await page.goto(`${origin}/ru/`);
            await expect(page.locator("#offline-use-btn")).toHaveCount(0);
            await expect(page.getByRole("button", { name: "Без интернета" })).toHaveCount(0);
            expect(page.url()).toBe(`${origin}/ru/`);
            await page.screenshot({ path: info.outputPath("offline-choice.png") });
            expect(errors).toEqual([]);
        });
    });
}
