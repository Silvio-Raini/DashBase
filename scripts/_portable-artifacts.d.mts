import type { PortableManifest } from "../src/portable/manifest.mjs";
export declare function readPortableArtifacts(
    manifestPath: string,
    allowDevelopment?: boolean,
    allowCustom?: boolean,
): PortableManifest;
