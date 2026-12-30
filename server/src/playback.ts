import { randomUUID } from "node:crypto";
import type { Deps } from "./deps.js";
import { canRunFollowUp } from "./processing-state.js";
import type { AssetRow, JobRow } from "./store/types.js";
import { renderPlaybackCopy } from "./trim.js";

export const PLAYBACK_JOB = "playback";

export interface PlaybackProfile {
    maxHeight: number;
    maxrateKbps: number;
}

/**
 * Dashcam originals run at 20-35 Mbit/s, more than most connections sustain
 * for two cameras at once. The main view streams 1080p, other cameras 720p.
 */
const MAIN_PROFILE: PlaybackProfile = { maxHeight: 1080, maxrateKbps: 6000 };
const SIDE_PROFILE: PlaybackProfile = { maxHeight: 720, maxrateKbps: 3000 };

/** Null when the original already streams as lightly as the copy would. */
export function playbackProfile(asset: AssetRow): PlaybackProfile | null {
    if (!asset.contentType.startsWith("video/")) return null;
    const profile = asset.channel && asset.channel !== "front" ? SIDE_PROFILE : MAIN_PROFILE;
    const heightOk = asset.height != null && asset.height <= profile.maxHeight;
    const bitrateKbps =
        asset.durationSec != null && asset.durationSec > 0 ? (asset.byteSize * 8) / asset.durationSec / 1000 : null;
    const bitrateOk = bitrateKbps != null && bitrateKbps <= profile.maxrateKbps * 1.5;
    return heightOk && bitrateOk ? null : profile;
}

export async function enqueuePlayback(deps: Deps, asset: AssetRow): Promise<void> {
    if (asset.playbackStorageKey || !playbackProfile(asset)) return;
    const now = deps.now().toISOString();
    await deps.store.enqueueJob({
        id: randomUUID(),
        userId: asset.userId,
        assetId: asset.id,
        kind: PLAYBACK_JOB,
        status: "queued",
        attempts: 0,
        maxAttempts: 2,
        runAfter: now,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        payload: {},
    });
}

/** Queues copies for videos that became ready before playback copies existed. */
export async function backfillPlayback(deps: Deps): Promise<void> {
    for (const asset of await deps.store.listVideosWithoutPlayback(PLAYBACK_JOB)) {
        await enqueuePlayback(deps, asset);
    }
}

export async function playbackJob(deps: Deps, job: JobRow): Promise<void> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (!asset || !canRunFollowUp(asset) || asset.playbackStorageKey) return;
    const profile = playbackProfile(asset);
    if (!profile) return;
    const key = `${asset.storageKey}.playback.mp4`;
    await renderPlaybackCopy(deps, asset.storageKey, key, profile.maxHeight, profile.maxrateKbps);
    const head = await deps.storage.head(key);
    if (!head || head.size === 0) throw new Error("playback copy is empty");
    await deps.store.updateAsset(
        asset.id,
        { playbackStorageKey: key, playbackByteSize: head.size },
        deps.now().toISOString(),
    );
}
