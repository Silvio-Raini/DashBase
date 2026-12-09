/** Downloads a cloud asset into OPFS, reusing a complete local copy when present. */
export async function downloadCloudAsset(
    asset: { id: string; filename: string; byteSize: number; contentType?: string },
    onProgress?: (ratio: number) => void,
): Promise<File> {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("dashbase", { create: true });
    const assetDir = await dir.getDirectoryHandle(asset.id, { create: true });
    const name = opfsName(asset.filename);
    try {
        const existing = await assetDir.getFileHandle(name);
        const stored = await existing.getFile();
        if (stored.size === asset.byteSize) return namedFile(stored, asset);
    } catch {
        // No complete local copy yet.
    }
    const handle = await assetDir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    const response = await fetch(`/api/assets/${asset.id}/content`, { credentials: "include" });
    if (!response.ok || !response.body) throw new Error("download failed");
    const total = Number(response.headers.get("content-length") || asset.byteSize);
    const reader = response.body.getReader();
    let got = 0;
    while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value) await writable.write(chunk.value);
        got += chunk.value.byteLength;
        if (total > 0) onProgress?.(got / total);
    }
    await writable.close();
    return namedFile(await handle.getFile(), asset);
}

function namedFile(
    stored: File,
    asset: { filename: string; contentType?: string },
): File {
    if (stored.name === asset.filename) return stored;
    return new File([stored], asset.filename, {
        type: asset.contentType || stored.type,
        lastModified: stored.lastModified,
    });
}

function opfsName(filename: string): string {
    let base = "";
    for (const char of filename) {
        const code = char.charCodeAt(0);
        base += code < 32 || '\\/<>:"|?*'.includes(char) ? "_" : char;
    }
    base = base.trim();
    return base || "clip.mp4";
}
