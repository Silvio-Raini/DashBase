import type { Deps } from "./deps.js";
import type { AssetRow, UploadRow } from "./store/types.js";

/** True when this original's hash already belongs to another kept recording. */
export async function storedOriginalForHash(deps: Deps, asset: AssetRow, sha256: string): Promise<AssetRow | null> {
    if (asset.kind !== "original") return null;
    return deps.store.findOriginalBySha256(asset.userId, sha256, asset.id);
}

/** Drops a completed upload that matched an existing original, including its bytes. */
export async function discardDuplicateUpload(deps: Deps, upload: UploadRow, asset: AssetRow): Promise<void> {
    await deps.storage.delete(asset.storageKey);
    await deps.store.abortUpload(upload.userId, upload.id, deps.now().toISOString());
}

/** Drops a processed original that matched an existing recording after a race. */
export async function discardDuplicateAsset(deps: Deps, asset: AssetRow): Promise<void> {
    await deps.storage.delete(asset.storageKey);
    if (asset.posterStorageKey) await deps.storage.delete(asset.posterStorageKey);
    if (asset.playbackStorageKey) await deps.storage.delete(asset.playbackStorageKey);
    await deps.store.softDeleteAsset(asset.userId, asset.id, deps.now().toISOString());
}
