import { captureFrames } from "../capture-frames.js";
import { captureGroups, isGroupedOriginal } from "../capture-groups.js";
import type { Deps } from "../deps.js";
import { canRunFollowUp, queuedJob } from "../processing-state.js";
import { baseName } from "../recorded-at.js";
import type { AssetRow, JobRow, ProcessingStepState } from "../store/types.js";
import { distanceProfile, type DistanceFacing } from "./calibration.js";
import { localVehicleScanner } from "./detect.js";
import { analyzeVehicles, isMeasurableFrame } from "./estimate.js";
import { type PlatePath, platePaths } from "./plate-scale.js";

export const DISTANCE_JOB = "distance";
/** Bump when existing front recordings should be measured again. */
export const DISTANCE_VERSION = 1;
/** Rear estimates live in the same table; a later rear-only change bumps this. */
export const REAR_DISTANCE_VERSION = 1;
const DISTANCE_ATTEMPTS = 3;

/**
 * Only an original shows the road at the assumed scale. Exports may be
 * cropped, combined or sped up. Parking clips named as such are skipped.
 */
function isMeasurableOriginal(asset: AssetRow): boolean {
    if (!isGroupedOriginal(asset) || !asset.width || !asset.height) return false;
    if (!isMeasurableFrame(asset.width, asset.height)) return false;
    return !captureFrames.filenameFacts(baseName(asset.filename)).parking;
}

/**
 * Front keeps the existing rule: a missing or guessed front channel still
 * counts, and of a capture only the camera in the front slot is measured.
 * Rear needs a filename that names the rear mount with confidence. Interior,
 * side and guessed rear letters stay out.
 */
export function facingFromFilename(asset: AssetRow): DistanceFacing | "front-candidate" | null {
    if (!isMeasurableOriginal(asset)) return null;
    const facts = captureFrames.filenameFacts(baseName(asset.filename));
    if (facts.channel === "rear" && facts.confident) return "rear";
    if (facts.channel === "interior" || facts.channel === "side") return null;
    if (facts.channel === "rear") return null;
    return "front-candidate";
}

/** Ids of the recordings that fill the front slot of their capture. */
function frontSlots(rows: readonly AssetRow[]): Set<string> {
    const front = new Set<string>();
    for (const group of captureGroups(rows)) {
        for (const [id, slot] of group.slots) if (slot === "front") front.add(id);
    }
    return front;
}

async function facingOf(deps: Deps, asset: AssetRow): Promise<DistanceFacing | null> {
    const named = facingFromFilename(asset);
    if (named === "rear") return "rear";
    if (named !== "front-candidate") return null;
    const others = (await deps.store.listOriginalVideos(asset.userId)).filter((row) => row.id !== asset.id);
    return frontSlots([asset, ...others]).has(asset.id) ? "front" : null;
}

/** Front cameras in the front slot, and recordings whose filename confidently names the rear camera. */
export async function canMeasureDistance(deps: Deps, asset: AssetRow): Promise<boolean> {
    return (await facingOf(deps, asset)) !== null;
}

export async function distanceFacing(deps: Deps, asset: AssetRow): Promise<DistanceFacing | null> {
    return facingOf(deps, asset);
}

function versionOf(facing: DistanceFacing): number {
    return facing === "rear" ? REAR_DISTANCE_VERSION : DISTANCE_VERSION;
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
    const candidates = (await deps.store.listVideosNeedingDistance(DISTANCE_VERSION, REAR_DISTANCE_VERSION)).filter(
        isMeasurableOriginal,
    );
    const byOwner = new Map<string, AssetRow[]>();
    for (const asset of candidates) {
        const list = byOwner.get(asset.userId);
        if (list) list.push(asset);
        else byOwner.set(asset.userId, [asset]);
    }
    for (const [userId, assets] of byOwner) {
        const originals = await deps.store.listOriginalVideos(userId);
        const front = frontSlots(originals);
        for (const asset of assets) {
            const named = facingFromFilename(asset);
            if (named === "rear") await queue(deps, asset);
            else if (named === "front-candidate" && front.has(asset.id)) await queue(deps, asset);
        }
    }
}

export async function distanceJob(deps: Deps, job: JobRow): Promise<ProcessingStepState> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (!asset || asset.userId !== job.userId || !canRunFollowUp(asset)) return "skipped";
    // Another camera of the capture may have arrived since the job was queued.
    const facing = await facingOf(deps, asset);
    if (!facing) return "skipped";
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
        facing,
    });
    const plates = frames.length > 0 ? await storedPlates(deps, asset, view.width / asset.width!, facing) : [];
    const analysis = analyzeVehicles(frames, view, plates, facing);
    await deps.store.putFollowingDistance(
        asset.userId,
        asset.id,
        analysis,
        versionOf(facing),
        deps.now().toISOString(),
    );
    return "done";
}

/** The worker reads plates first. Without them the class widths alone size the vehicles. */
async function storedPlates(deps: Deps, asset: AssetRow, scale: number, facing: DistanceFacing): Promise<PlatePath[]> {
    try {
        return platePaths(
            await deps.store.listPlateReadings(asset.userId, asset.id),
            scale,
            distanceProfile(facing).plateMinCharacters,
        );
    } catch (err) {
        console.error("plates for distance unavailable", asset.id, err instanceof Error ? err.message : "error");
        return [];
    }
}
