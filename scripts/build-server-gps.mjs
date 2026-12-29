import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

// The production image ships server/ without the web sources or their
// node_modules, so the worker's GPS extractor is bundled into one file.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const destination = resolve(root, "dist-server/node-gps.mjs");

const build = await rolldown({ input: resolve(root, "src/cloud/node-gps.ts"), platform: "node" });
try {
    await build.write({ file: destination, format: "esm", codeSplitting: false });
} finally {
    await build.close();
}
process.stdout.write(`${destination}\n`);
