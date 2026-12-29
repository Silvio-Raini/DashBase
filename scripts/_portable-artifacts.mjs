import { matchesArtifactIntegrity } from "./_artifact-integrity.mjs";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parsePortableManifest } from "../src/portable/manifest.mjs";

export function readPortableArtifacts(manifestPath, allowDevelopment = false, allowCustom = false) {
    const manifest = parsePortableManifest(
        JSON.parse(readFileSync(manifestPath, "utf8")),
        allowDevelopment,
        allowCustom,
    );
    if (!manifest) throw new Error("invalid portable artifact manifest");
    for (const file of Object.values(manifest.files)) {
        const bytes = readFileSync(resolve(dirname(manifestPath), file.filename));
        if (!matchesArtifactIntegrity(bytes, file)) {
            throw new Error(`portable artifact integrity mismatch: ${file.filename}`);
        }
    }
    return manifest;
}
