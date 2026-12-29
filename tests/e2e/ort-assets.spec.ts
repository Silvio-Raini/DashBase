import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { rolldown } from "rolldown";
import { computeTrackerAssets } from "../../vite-plugins/tracker-assets.js";
import { presetLocalStorage, REPO_ROOT } from "./_fixtures.js";

const assets = computeTrackerAssets("build").app;
const runtime = assets.ort.webgpu;
const harnessUrl = "/assets/ort-test-harness.js";
const bundleUrl = "/assets/ort-test-bundle.mjs";
let harness: string;

test.beforeAll(async () => {
    const bundle = await rolldown({
        input: resolve(REPO_ROOT, "tests/helpers/ort-harness.ts"),
        platform: "browser",
        resolve: { extensionAlias: { ".js": [".ts", ".js"] } },
        transform: { define: { __DC_TRACKER_ASSETS__: JSON.stringify(assets) } },
        plugins: [
            {
                name: "ort-test-runtime",
                resolveId(source) {
                    if (source.startsWith("onnxruntime-web/")) return { id: bundleUrl, external: true };
                },
            },
        ],
    });
    try {
        const output = await bundle.generate({ format: "es", codeSplitting: false });
        const chunk = output.output.find((entry) => entry.type === "chunk");
        if (!chunk) throw new Error("ort harness bundle missing");
        harness = chunk.code;
    } finally {
        await bundle.close();
    }
});

async function runInference(page: Page) {
    return page.evaluate(
        async ({ harnessUrl, runtime, modelUrl }) => {
            const worker = new Worker(harnessUrl, { type: "module" });
            try {
                return await new Promise<{
                    ok: boolean;
                    error?: string;
                    outputs?: Record<string, { dims: number[]; finite: boolean }>;
                    reusedOutputs?: Record<string, { dims: number[]; finite: boolean }>;
                    binaryReleased?: boolean;
                    loadedBinaryBytes?: number;
                    retainedBinaryBytes?: number;
                }>((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error("ort inference timeout")), 30_000);
                    worker.onmessage = (event) => {
                        clearTimeout(timer);
                        resolve(event.data);
                    };
                    worker.onerror = (event) => {
                        clearTimeout(timer);
                        reject(new Error(event.message));
                    };
                    worker.postMessage({ assets: runtime, modelUrl });
                });
            } finally {
                worker.terminate();
            }
        },
        { harnessUrl, runtime, modelUrl: new URL(assets.models.tracker.url, "http://localhost:4173").href },
    );
}

test("split asyncify WASM infers from the published assets", { tag: "@golden-blur" }, async ({ page, context }) => {
    test.setTimeout(120_000);
    if (!("parts" in runtime.wasm)) throw new Error("this regression requires a split runtime");
    const parts = runtime.wasm.parts;
    expect(parts.length).toBeGreaterThan(1);
    await presetLocalStorage(page, { lang: "en" });
    await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== "http://localhost:4173") return route.abort();
        if (url.pathname === harnessUrl) return route.fulfill({ contentType: "text/javascript", body: harness });
        if (url.pathname === bundleUrl)
            return route.fulfill({
                contentType: "text/javascript",
                body: readFileSync(resolve(REPO_ROOT, "node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs")),
            });
        return route.continue();
    });
    await page.goto("/en/");
    // Match the production consent gate: it warms every binary piece
    // from the main thread before starting an inference worker.
    await page.evaluate(
        async (urls) => Promise.all(urls.map(async (url) => (await fetch(url)).arrayBuffer())),
        [...parts.map((part) => part.url), assets.models.tracker.url],
    );
    const result = await runInference(page);
    expect(result.ok, result.error).toBe(true);
    expect(result.binaryReleased).toBe(true);
    expect(result.loadedBinaryBytes, "the runtime is assembled only once for both sessions").toBe(runtime.wasm.bytes);
    expect(result.retainedBinaryBytes, "Emscripten's retained views must no longer hold the source binary").toBe(0);
    expect(Object.keys(result.outputs!)).toEqual(["output1", "output2", "output3"]);
    expect(Object.values(result.outputs!).every((output) => output.finite)).toBe(true);
    expect(result.reusedOutputs, "a new session can infer after the source binary is released").toEqual(result.outputs);
});
