import { captureGroups, channelOf, isGroupedOriginal } from "../capture-groups.js";
import type { Deps } from "../deps.js";
import { canRunFollowUp, queuedJob } from "../processing-state.js";
import type { AssetRow, JobRow, ProcessingStepState } from "../store/types.js";
import type { CameraFacing, VideoAnalyzer } from "./analyzer.js";
import { localVideoAnalyzer } from "./pipeline.js";
import { checkAnalysis } from "./validate.js";

export const ANALYSIS_JOB = "analysis";
/** Bump when existing recordings should be analyzed again. Imports are kept. */
export const ANALYSIS_VERSION = 5;
const ANALYSIS_ATTEMPTS = 2;

/**
 * Front and rear originals are analyzed. Cabin cameras show no traffic, and
 * exports may be cropped, combined or sped up.
 */
function facingOf(asset: AssetRow, slot: string | undefined): CameraFacing | null {
    if (!isGroupedOriginal(asset) || !asset.width || !asset.height) return null;
    const channel = channelOf(asset) ?? slot ?? "front";
    return channel === "front" || channel === "rear" ? channel : null;
}

function slotsOf(rows: readonly AssetRow[]): Map<string, string> {
    return new Map(captureGroups(rows).flatMap((group) => [...group.slots]));
}

async function cameraFacing(deps: Deps, asset: AssetRow): Promise<CameraFacing | null> {
    if (!facingOf(asset, undefined)) return null;
    const others = (await deps.store.listOriginalVideos(asset.userId)).filter((row) => row.id !== asset.id);
    return facingOf(asset, slotsOf([asset, ...others]).get(asset.id));
}

async function queue(deps: Deps, asset: AssetRow): Promise<void> {
    await deps.store.enqueueJob(queuedJob(asset, ANALYSIS_JOB, ANALYSIS_ATTEMPTS, deps.now().toISOString()));
}

/** False when the recording is not one to analyze. */
export async function enqueueAnalysis(deps: Deps, asset: AssetRow): Promise<boolean> {
    if (!(await cameraFacing(deps, asset))) return false;
    await queue(deps, asset);
    return true;
}

/** Queues recordings that were ready before the analysis existed or have an outdated one. */
export async function backfillAnalysis(deps: Deps): Promise<void> {
    const candidates = (await deps.store.listVideosNeedingAnalysis(ANALYSIS_VERSION)).filter(
        (asset) => facingOf(asset, undefined) !== null,
    );
    const slots = new Map<string, Map<string, string>>();
    for (const asset of candidates) {
        let owned = slots.get(asset.userId);
        if (!owned) {
            owned = slotsOf(await deps.store.listOriginalVideos(asset.userId));
            slots.set(asset.userId, owned);
        }
        if (facingOf(asset, owned.get(asset.id))) await queue(deps, asset);
    }
}

export async function analysisJob(deps: Deps, job: JobRow): Promise<ProcessingStepState> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (!asset || asset.userId !== job.userId || !canRunFollowUp(asset)) return "skipped";
    const facing = await cameraFacing(deps, asset);
    if (!facing) return "skipped";
    if ((await deps.store.videoAnalysis(asset.userId, asset.id))?.origin === "import") return "done";
    const mediaPath = async (key: string) =>
        (deps.storage.localPath ? await deps.storage.localPath(key) : null) ??
        // The decoder reads while the models run, which can take many minutes.
        (await deps.storage.presignGet(key, 3600));
    const analyzer: VideoAnalyzer = deps.analyzer ?? localVideoAnalyzer;
    const result = await analyzer.analyze({
        // Small signs and lights need the full resolution of the original.
        path: await mediaPath(asset.storageKey),
        ...(asset.playbackStorageKey ? { fallbackPath: await mediaPath(asset.playbackStorageKey) } : {}),
        width: asset.width!,
        height: asset.height!,
        durationSec: asset.durationSec,
        facing,
    });
    const checked = checkAnalysis(result, asset.id);
    if (!checked.isValid) throw new Error(`video analysis produced invalid data at ${checked.path}`);
    await deps.store.putVideoAnalysis(
        asset.userId,
        asset.id,
        { analysis: checked.analysis, origin: "auto", version: ANALYSIS_VERSION },
        deps.now().toISOString(),
    );
    return "done";
}
