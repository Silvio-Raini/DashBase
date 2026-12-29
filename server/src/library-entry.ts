import { compareChannels } from "./capture-groups.js";
import type { AssetRow } from "./store/types.js";

/**
 * One library row before capture-group collapse: an approved clip, or an
 * approved original nothing was cut from. Matches `LIBRARY_ENTRY` in postgres.
 */
export function isLibraryAsset(row: AssetRow, all: AssetRow[]): boolean {
    if (row.deletedAt || row.reviewStatus !== "approved") return false;
    if (row.kind === "export") {
        if (!row.batchId) return true;
        return !all.some(
            (lead) =>
                lead.id !== row.id &&
                lead.kind === "export" &&
                lead.batchId === row.batchId &&
                !lead.deletedAt &&
                compareChannels(lead, row) < 0,
        );
    }
    if (row.kind !== "original") return false;
    return !all.some((child) => child.parentAssetId === row.id && !child.deletedAt);
}

/** Review waits until processing finishes; uploads stay on the upload tray. */
export function isPendingAsset(row: AssetRow): boolean {
    return (
        row.kind === "original" && row.reviewStatus === "pending" && (row.status === "ready" || row.status === "failed")
    );
}
