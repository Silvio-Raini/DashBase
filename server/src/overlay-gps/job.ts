import { captureGroups, compareChannels, isGroupedOriginal } from "../capture-groups.js";
import type { Deps } from "../deps.js";
import { canRunFollowUp, isSettled, OVERLAY_GPS_JOB, queuedJob } from "../processing-state.js";
import type { AssetRow, GpsPoint, JobRow, ProcessingStepState } from "../store/types.js";
import { localOverlayGpsReader, samplePlan } from "./read.js";

/** Bump to read the overlay of recordings without GPS again. */
export const OVERLAY_GPS_VERSION = 1;

/** Access to the GPS the files themselves carry. */
export interface FileGps {
    /** Reads and stores the file's own track again; true when the asset has one. */
    refresh(asset: AssetRow): Promise<boolean>;
    /** Whether the file of `asset` carries a track, without storing it. */
    has(asset: AssetRow): Promise<boolean>;
    store(asset: AssetRow, points: GpsPoint[]): Promise<void>;
}

/** Queues the overlay read for a video without GPS. False when it cannot apply. */
export async function enqueueOverlayGps(deps: Deps, asset: AssetRow): Promise<boolean> {
    if (!asset.contentType.startsWith("video/") || (asset.kind !== "original" && asset.kind !== "export")) {
        return false;
    }
    // Without a duration ffmpeg could not read the file.
    if (!samplePlan(asset.durationSec ?? 0)) return false;
    // One attempt: an interrupted read is not worth holding the recording again.
    const job = queuedJob(asset, OVERLAY_GPS_JOB, 1, deps.now().toISOString());
    await deps.store.enqueueJob({ ...job, payload: { version: OVERLAY_GPS_VERSION } });
    return true;
}

/** Queues the overlay read once for recordings processed before this reader existed. */
export async function backfillOverlayGps(deps: Deps): Promise<void> {
    for (const asset of await deps.store.listVideosNeedingOverlayGps(OVERLAY_GPS_JOB, OVERLAY_GPS_VERSION)) {
        await enqueueOverlayGps(deps, asset);
    }
}

/**
 * Stores the track read from the picture unless the file, or another camera
 * of the same capture, has one. Never throws for an unreadable overlay.
 */
export async function overlayGpsJob(deps: Deps, job: JobRow, files: FileGps): Promise<ProcessingStepState> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (!asset || !canRunFollowUp(asset)) return "skipped";
    try {
        if (await hasTrack(deps, asset)) return "done";
        // A clip takes its parent's track, and a GPS file may have come in since.
        if ((asset.parentAssetId || asset.batchId) && (await files.refresh(asset))) return "done";
        const capture = await captureOf(deps, asset);
        const siblings = capture.filter((row) => row.id !== asset.id);
        if (await anyHasTrack(deps, siblings, files)) return "skipped";
        if (await readLeadingCameras(deps, capture.slice(0, capture.indexOf(asset)), files)) return "skipped";
        return (await readAndStore(deps, asset, files)) ? "done" : "skipped";
    } catch (err) {
        logFailure("overlay gps read failed", asset, err);
        return (await hasTrack(deps, asset)) ? "done" : "skipped";
    }
}

/**
 * The library lists a capture under its leading camera and counts that
 * camera's track, so the leading cameras still waiting are read first.
 */
async function readLeadingCameras(deps: Deps, leading: AssetRow[], files: FileGps): Promise<boolean> {
    if (leading.length === 0) return false;
    const jobs = await deps.store.listJobsForAssets(leading.map((row) => row.id));
    for (const camera of leading) {
        const isWaiting = jobs.some(
            (job) => job.assetId === camera.id && job.kind === OVERLAY_GPS_JOB && job.status === "queued",
        );
        if (!isWaiting || !canRunFollowUp(camera)) continue;
        try {
            if (await readAndStore(deps, camera, files)) return true;
        } catch (err) {
            logFailure("overlay gps read failed", camera, err);
        }
    }
    return false;
}

/** True when the asset has a track afterwards. */
async function readAndStore(deps: Deps, asset: AssetRow, files: FileGps): Promise<boolean> {
    const reader = deps.overlayGps ?? localOverlayGpsReader;
    const points = await reader.readOverlay({
        path: await mediaPath(deps, asset.storageKey),
        durationSec: asset.durationSec,
    });
    if (await hasTrack(deps, asset)) return true;
    if (points.length === 0) return false;
    const current = await deps.store.getAssetById(asset.id);
    if (!current) return false;
    await files.store(current, points);
    return true;
}

function logFailure(what: string, asset: AssetRow, err: unknown): void {
    // The first line only: ffmpeg errors go on with the command and its input.
    const reason = err instanceof Error ? (err.message.split("\n")[0] ?? "") : "error";
    console.error(what, asset.id, reason.startsWith("Command failed") ? "ffmpeg failed" : reason);
}

/**
 * Removes tracks read from the picture of other cameras in the capture once
 * one camera brings a real track, so the real one is what the capture shows.
 */
export async function dropSiblingOverlayTracks(deps: Deps, asset: AssetRow, files: FileGps): Promise<void> {
    if (!isGroupedOriginal(asset)) return;
    const siblings = (await captureOf(deps, asset)).filter((row) => row.id !== asset.id && row.hasGps);
    if (siblings.length === 0) return;
    const jobs = await deps.store.listJobsForAssets([asset.id, ...siblings.map((row) => row.id)]);
    const wasRead = (row: AssetRow) => jobs.some((job) => job.assetId === row.id && job.kind === OVERLAY_GPS_JOB);
    const candidates = siblings.filter(wasRead);
    if (candidates.length === 0) return;
    try {
        if (wasRead(asset) && !(await files.has(asset))) return;
        for (const sibling of candidates) {
            if (!(await files.has(sibling))) await files.store(sibling, []);
        }
    } catch (err) {
        logFailure("overlay gps cleanup failed", asset, err);
    }
}

async function hasTrack(deps: Deps, asset: AssetRow): Promise<boolean> {
    return (await deps.store.gpsPoints(asset.id)).length > 0;
}

/** The usable cameras shown together with `asset`, leading camera first. */
async function captureOf(deps: Deps, asset: AssetRow): Promise<AssetRow[]> {
    let members: AssetRow[] = [];
    if (isGroupedOriginal(asset)) {
        const others = (await deps.store.listOriginalVideos(asset.userId)).filter((row) => row.id !== asset.id);
        if (others.length === 0) return [asset];
        members = captureGroups([asset, ...others]).find((group) => group.slots.has(asset.id))?.members ?? [];
    } else if (asset.kind === "export" && asset.batchId) {
        members = (await deps.store.assetsInBatch(asset.userId, asset.batchId))
            .filter((row) => row.kind === "export" && row.contentType.startsWith("video/"))
            .sort(compareChannels);
    }
    return members
        .filter(
            (row) =>
                row.id === asset.id ||
                (row.status !== "failed" && row.status !== "uploading" && row.reviewStatus === asset.reviewStatus),
        )
        .map((row) => (row.id === asset.id ? asset : row));
}

async function anyHasTrack(deps: Deps, siblings: AssetRow[], files: FileGps): Promise<boolean> {
    for (const sibling of siblings) {
        if (await hasTrack(deps, sibling)) return true;
        const isExamined = sibling.status === "ready" || isSettled(sibling.processingSteps?.gps);
        if (!isExamined && (await files.has(sibling))) return true;
    }
    return false;
}

async function mediaPath(deps: Deps, storageKey: string): Promise<string> {
    const local = deps.storage.localPath ? await deps.storage.localPath(storageKey) : null;
    return local ?? deps.storage.presignGet(storageKey, 600);
}
