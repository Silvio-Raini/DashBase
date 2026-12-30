import { type CaptureChannel, captureFrames } from "./capture-frames.js";
import { baseName, channelFromFilename, parseRecordingTimeFromName } from "./recorded-at.js";
import type { AssetRow } from "./store/types.js";

const CHANNEL_RANK: Record<string, number> = {
    front: 0,
    rear: 1,
    interior: 2,
    side: 3,
};

export interface CaptureGroup {
    /** Stable while the same camera leads the capture. */
    key: string;
    /** Front first. */
    members: AssetRow[];
    /** The slot each member fills in the capture. */
    slots: Map<string, CaptureChannel>;
}

/**
 * Splits assets into captures, in the order their first member appears.
 * Originals follow the editor's frame grouping (src/cloud/capture-frames.ts),
 * computed from the stored metadata on every call.
 */
export function captureGroups(rows: readonly AssetRow[]): CaptureGroup[] {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const groupOf = new Map<string, CaptureGroup>();
    // A fixed input order keeps ties independent of the list's sort.
    const originals = rows
        .filter(isGroupedOriginal)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const captures = captureFrames.groupCaptures(
        originals.map((row) => ({
            id: row.id,
            filename: baseName(row.filename),
            owner: row.userId,
            fallbackStartMs: fallbackStartMs(row),
            fallbackChannel: row.channel,
            durationSec: row.durationSec,
        })),
    );
    for (const capture of captures) {
        const group: CaptureGroup = {
            key: `capture:${capture[0]!.id}`,
            members: capture.map((member) => byId.get(member.id)!),
            slots: new Map(capture.map((member) => [member.id, member.channel])),
        };
        for (const member of capture) groupOf.set(member.id, group);
    }
    const others = new Map<string, CaptureGroup>();
    for (const row of rows) {
        if (groupOf.has(row.id)) continue;
        // Clips of one approval share a batch, one per camera.
        const key = row.kind === "export" && row.batchId ? `approval:${row.userId}:${row.batchId}` : `id:${row.id}`;
        const group = others.get(key) ?? { key, members: [], slots: new Map<string, CaptureChannel>() };
        group.members.push(row);
        group.members.sort(compareChannels);
        others.set(key, group);
        groupOf.set(row.id, group);
    }
    return [...new Set(rows.map((row) => groupOf.get(row.id)!))];
}

/** Collapses multi-camera captures to one list row; leaves unrelated assets alone. */
export function collapseCaptureGroups(rows: AssetRow[]): AssetRow[] {
    return captureGroups(rows).map((group) => leadOf(group));
}

/** The capture's first camera, unless that one failed and another is usable. */
export function leadOf(group: CaptureGroup): AssetRow {
    const lead = group.members[0];
    if (!lead) throw new Error("empty capture group");
    if (lead.status !== "failed") return lead;
    return group.members.find((member) => member.status === "ready") ?? lead;
}

/** Channel of an asset, also before the worker stored it. */
export function channelOf(row: AssetRow): string | null {
    if (!isGroupedOriginal(row)) return row.channel;
    return channelFromFilename(row.filename) ?? row.channel;
}

/** Recording clock of an asset, also before the worker stored it. */
export function recordedAtOf(row: AssetRow): string | null {
    if (row.recordedAt || !isGroupedOriginal(row)) return row.recordedAt;
    return parseRecordingTimeFromName(row.filename)?.toISOString() ?? null;
}

export function isGroupedOriginal(row: AssetRow): boolean {
    return row.kind === "original" && row.contentType.startsWith("video/");
}

function fallbackStartMs(row: AssetRow): number | null {
    const stored = row.recordedAt ? Date.parse(row.recordedAt) : Number.NaN;
    if (Number.isFinite(stored)) return stored;
    return parseRecordingTimeFromName(row.filename)?.getTime() ?? null;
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
