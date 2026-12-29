import { computeTrackerAssets } from "../../vite-plugins/tracker-assets.js";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;
test.use({ serviceWorkers: "allow" });
test.beforeAll(async () => {
    server = await createServer({ server: { host: "127.0.0.1", port: 0, open: false }, logLevel: "error" });
    await server.listen();
    origin = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
});
test.afterAll(async () => {
    await server?.close();
});

test("runs verified ONNX inference directly through the development server", async ({ page }) => {
    test.setTimeout(120_000);
    const assets = computeTrackerAssets("serve").app;
    await page.goto(`${origin}/`);
    const result = await page.evaluate(async (assets) => {
        const worker = new Worker("/tests/helpers/ort-harness.ts", { type: "module" });
        try {
            return await new Promise<{
                ok: boolean;
                error?: string;
                binaryReleased?: boolean;
                outputs?: Record<string, { finite: boolean }>;
            }>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("dev inference timed out")), 60_000);
                worker.onmessage = (event) => {
                    clearTimeout(timer);
                    resolve(event.data);
                };
                worker.onerror = (event) => {
                    clearTimeout(timer);
                    reject(new Error(event.message));
                };
                worker.postMessage({ assets: assets.ort.webgpu, modelUrl: assets.models.tracker.url });
            });
        } finally {
            worker.terminate();
        }
    }, assets);
    expect(result.ok, result.error).toBe(true);
    expect(result.binaryReleased).toBe(true);
    expect(Object.values(result.outputs!).every((output) => output.finite)).toBe(true);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});

test("serves edited map styles without restarting Vite", async ({ request }, info) => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { computeMapStyles, mapStylesPlugin } = await import("../../vite-plugins/map-styles.js");
    const root = info.outputPath("map-style-dev");
    const path = resolve(root, "public/styles/light.json");
    mkdirSync(resolve(root, "public/styles"), { recursive: true });
    writeFileSync(path, '{"name":"first"}');
    const styles = computeMapStyles("serve", root);
    const local = await createServer({
        configFile: false,
        root,
        plugins: [mapStylesPlugin(styles)],
        server: { host: "127.0.0.1", port: 0, open: false },
        logLevel: "error",
    });
    try {
        await local.listen();
        const url = new URL(styles.urls.light, local.resolvedUrls!.local[0]).href;
        expect(await (await request.get(url)).json()).toEqual({ name: "first" });
        writeFileSync(path, '{"name":"edited"}');
        expect(await (await request.get(url)).json()).toEqual({ name: "edited" });
    } finally {
        await local.close();
    }
});
