import { captureStemFromFilename } from "./recorded-at.js";
import type { AssetRow } from "./store/types.js";

const CHANNEL_RANK: Record<string, number> = {
    front: 0,
    rear: 1,
    interior: 2,
    side: 3,
};

/**
 * Collapses multi-camera captures to one list row.
 * Prefer front, then rear, interior, side; leave unrelated assets alone.
 */
export function collapseCaptureGroups(rows: AssetRow[]): AssetRow[] {
    const groups = new Map<string, AssetRow[]>();
    for (const row of rows) {
        const key = captureGroupKey(row);
        const list = groups.get(key);
        if (list) list.push(row);
        else groups.set(key, [row]);
    }
    const seen = new Set<string>();
    const out: AssetRow[] = [];
    for (const row of rows) {
        const key = captureGroupKey(row);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(pickPreferredChannel(groups.get(key) ?? [row]));
    }
    return out;
}

export function captureGroupKey(row: AssetRow): string {
    // Clips of one approval share a batch, one per camera.
    if (row.kind === "export" && row.batchId) return `approval:${row.batchId}`;
    if (row.kind !== "original") return `id:${row.id}`;
    const stem = captureStemFromFilename(row.filename);
    if (stem) return `stem:${stem}`;
    if (row.batchId && row.recordedAt) return `batch:${row.batchId}:${row.recordedAt}`;
    return `id:${row.id}`;
}

export function pickPreferredChannel(members: AssetRow[]): AssetRow {
    if (members.length === 0) throw new Error("empty capture group");
    return members.slice().sort(compareChannels)[0]!;
}

/** Front first, then rear, interior, side; unknown channels last. */
export function compareChannels(left: AssetRow, right: AssetRow): number {
    const leftRank = CHANNEL_RANK[left.channel ?? ""] ?? 50;
    const rightRank = CHANNEL_RANK[right.channel ?? ""] ?? 50;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return left.filename.localeCompare(right.filename);
}
