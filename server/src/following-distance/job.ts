import { captureGroups, channelOf, isGroupedOriginal } from "../capture-groups.js";
import type { Deps } from "../deps.js";
import { canRunFollowUp, queuedJob } from "../processing-state.js";
import type { AssetRow, JobRow, ProcessingStepState } from "../store/types.js";
import { localVehicleScanner } from "./detect.js";
import { analyzeVehicles, isMeasurableFrame } from "./estimate.js";
import { type PlatePath, platePaths } from "./plate-scale.js";

export const DISTANCE_JOB = "distance";
/** Bump when existing recordings should be measured again. */
export const DISTANCE_VERSION = 1;
const DISTANCE_ATTEMPTS = 3;

/**
 * Only an original shows the road at the assumed scale. Exports may be
 * cropped, combined or sped up.
 */
function isMeasurableOriginal(asset: AssetRow): boolean {
    if (!isGroupedOriginal(asset) || !asset.width || !asset.height) return false;
    if (!isMeasurableFrame(asset.width, asset.height)) return false;
    const channel = channelOf(asset);
    return channel == null || channel === "front";
}

/** Ids of the recordings that fill the front slot of their capture. */
function frontSlots(rows: readonly AssetRow[]): Set<string> {
    const front = new Set<string>();
    for (const group of captureGroups(rows)) {
        for (const [id, slot] of group.slots) if (slot === "front") front.add(id);
    }
    return front;
}

/** Of a capture with several cameras only the front one is measured. */
export async function canMeasureDistance(deps: Deps, asset: AssetRow): Promise<boolean> {
    if (!isMeasurableOriginal(asset)) return false;
    const others = (await deps.store.listOriginalVideos(asset.userId)).filter((row) => row.id !== asset.id);
    return frontSlots([asset, ...others]).has(asset.id);
}

async function queue(deps: Deps, asset: AssetRow): Promise<void> {
    await deps.store.enqueueJob(queuedJob(asset, DISTANCE_JOB, DISTANCE_ATTEMPTS, deps.now().toISOString()));
}

/** False when the recording is not one to measure. */
export async function enqueueDistance(deps: Deps, asset: AssetRow): Promise<boolean> {
    if (!(await canMeasureDistance(deps, asset))) return false;
    await queue(deps, asset);
    return true;
}

/** Queues recordings that were ready before the estimate existed or have an outdated one. */
export async function backfillDistance(deps: Deps): Promise<void> {
    const candidates = (await deps.store.listVideosNeedingDistance(DISTANCE_VERSION)).filter(isMeasurableOriginal);
    const byOwner = new Map<string, AssetRow[]>();
    for (const asset of candidates) {
        const list = byOwner.get(asset.userId);
        if (list) list.push(asset);
        else byOwner.set(asset.userId, [asset]);
    }
    for (const [userId, assets] of byOwner) {
        const front = frontSlots(await deps.store.listOriginalVideos(userId));
        for (const asset of assets) if (front.has(asset.id)) await queue(deps, asset);
    }
}

export async function distanceJob(deps: Deps, job: JobRow): Promise<ProcessingStepState> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (!asset || asset.userId !== job.userId || !canRunFollowUp(asset)) return "skipped";
    // Another camera of the capture may have arrived since the job was queued.
    if (!(await canMeasureDistance(deps, asset))) return "skipped";
    // The lighter copy keeps the original's timing and is large enough for the detector.
    const key = asset.playbackStorageKey ?? asset.storageKey;
    const path =
        (deps.storage.localPath ? await deps.storage.localPath(key) : null) ??
        (await deps.storage.presignGet(key, 300));
    const scanner = deps.vehicles ?? localVehicleScanner;
    const { frames, view } = await scanner.scan({
        path,
        width: asset.width!,
        height: asset.height!,
        durationSec: asset.durationSec,
    });
    const plates = frames.length > 0 ? await storedPlates(deps, asset, view.width / asset.width!) : [];
    const analysis = analyzeVehicles(frames, view, plates);
    await deps.store.putFollowingDistance(asset.userId, asset.id, analysis, DISTANCE_VERSION, deps.now().toISOString());
    return "done";
}

/** The worker reads plates first. Without them the class widths alone size the vehicles. */
async function storedPlates(deps: Deps, asset: AssetRow, scale: number): Promise<PlatePath[]> {
    try {
        return platePaths(await deps.store.listPlateReadings(asset.userId, asset.id), scale);
    } catch (err) {
        console.error("plates for distance unavailable", asset.id, err instanceof Error ? err.message : "error");
        return [];
    }
}
