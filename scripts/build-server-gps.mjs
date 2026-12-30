import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

// The production image ships server/ without the web sources or their
// node_modules, so the editor code the server runs is bundled: the worker's
// GPS extractor and the camera grouping of captures.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

for (const name of ["node-gps", "capture-frames"]) {
    const destination = resolve(root, `dist-server/${name}.mjs`);
    const build = await rolldown({ input: resolve(root, `src/cloud/${name}.ts`), platform: "node" });
    try {
        await build.write({ file: destination, format: "esm", codeSplitting: false });
    } finally {
        await build.close();
    }
    process.stdout.write(`${destination}\n`);
}
