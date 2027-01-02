import { randomUUID } from "node:crypto";
import type { Deps } from "./deps.js";
import { discardDuplicateAsset, storedOriginalForHash } from "./duplicate-upload.js";
import { DISTANCE_JOB, distanceJob, enqueueDistance } from "./following-distance/job.js";
import { extractStoredTelemetry, recheckStoredTelemetry, type StoredEvent } from "./gps-file.js";
import { clipTrackFromParent, maxMeasuredSpeedMps, parseGpsText, trackDistanceM } from "./gps-text.js";
import {
    backfillOverlayGps,
    dropSiblingOverlayTracks,
    enqueueOverlayGps,
    type FileGps,
    overlayGpsJob,
} from "./overlay-gps/job.js";
import { enqueuePlayback, PLAYBACK_JOB, playbackJob, playbackProfile } from "./playback.js";
import { backfillPlates, enqueuePlates, platesJob } from "./plates/job.js";
import { PLATES_JOB } from "./plates/types.js";
import { hasMediaTools, posterJpeg, probeMedia } from "./probe.js";
import {
    canRunFollowUp,
    earlierStepMs,
    failedState,
    finishStep,
    GPS_JOB,
    initialSteps,
    isHeldForProcessing,
    isSettled,
    markCheckFailed,
    markStep,
    OVERLAY_GPS_JOB,
    queuedJob,
    settleProcessing,
    startStepClock,
    stepOfJob,
    waitsForAllSteps,
} from "./processing-state.js";
import { channelFromFilename, recordingTimeFromFilename } from "./recorded-at.js";
import { readRenderPayload } from "./render.js";
import type { AssetRow, GpsPoint, JobRow, ProcessingSteps, ProcessingStepState } from "./store/types.js";
import { ANALYSIS_JOB, analysisJob, enqueueAnalysis } from "./video-analysis/job.js";
import { renderBlurredRange, streamCopyRange } from "./trim.js";

/** Refresh interval for a running job lock. Shorter than the stale-job window. */
export const JOB_LOCK_HEARTBEAT_MS = 60_000;

/** A running job whose lock is older than this is treated as abandoned. */
export const JOB_STALE_MS = 90 * 60 * 1000;

export const WORKER_ID = "dashbase-worker";

const GPS_ATTEMPTS = 3;

/** Stops the next claim so a shutdown or restart does not pick up more work. */
let isAcceptingJobs = true;

export function beginJobShutdown(): void {
    isAcceptingJobs = false;
}

export function _resetForTests(): void {
    isAcceptingJobs = true;
}

/** Requeues jobs this worker still holds, so a stop or restart does not wait for the stale window. */
export async function requeueInterruptedJobs(deps: Deps): Promise<number> {
    return deps.store.requeueWorkerJobs(WORKER_ID, deps.now().toISOString());
}

export async function runDueJobs(deps: Deps, limit = 2): Promise<number> {
    if (!isAcceptingJobs) return 0;
    const now = deps.now().toISOString();
    // Longer than the slowest ffmpeg timeout, so a running encode is not started twice.
    const staleBefore = new Date(deps.now().getTime() - JOB_STALE_MS).toISOString();
    await deps.store.requeueStaleJobs(now, staleBefore);
    await expireUploads(deps, now);
    await settleProcessing(deps);
    let ran = 0;
    for (let i = 0; i < limit; i += 1) {
        if (!isAcceptingJobs) break;
        const job = await deps.store.claimJob(WORKER_ID, deps.now().toISOString());
        if (!job) break;
        ran += 1;
        const heartbeat = setInterval(() => {
            void deps.store.touchJob(job.id, WORKER_ID, deps.now().toISOString()).catch(() => {});
        }, JOB_LOCK_HEARTBEAT_MS);
        heartbeat.unref?.();
        const step = stepOfJob(job.kind);
        try {
            // Only a job that took the worker down with it gets claimed past its limit.
            if (job.attempts > job.maxAttempts) throw new Error("processing was interrupted");
            const target = step ? await deps.store.getAssetById(job.assetId) : null;
            const isTracked = target != null && isHeldForProcessing(target);
            const earlierMs = target ? earlierStepMs(target, job) : undefined;
            // Kept while running, so an interrupted job still finds it.
            if (step && isTracked) await markStep(deps, job.assetId, step, "running", earlierMs);
            const elapsedMs = startStepClock(deps, earlierMs);
            let outcome: ProcessingStepState = "done";
            if (job.kind === "render") await renderJob(deps, job);
            else if (job.kind === PLAYBACK_JOB) await playbackJob(deps, job);
            else if (job.kind === PLATES_JOB) await platesJob(deps, job);
            else if (job.kind === DISTANCE_JOB) outcome = await distanceJob(deps, job);
            else if (job.kind === ANALYSIS_JOB) outcome = await analysisJob(deps, job);
            else if (job.kind === GPS_JOB) outcome = await gpsJob(deps, job);
            else if (job.kind === OVERLAY_GPS_JOB) outcome = await overlayGpsJob(deps, job, fileGps(deps));
            else await processJob(deps, job.assetId);
            if (step && isTracked) await finishStep(deps, job.assetId, step, outcome, elapsedMs());
            await deps.store.finishJob(job.id, deps.now().toISOString(), WORKER_ID);
        } catch (err) {
            const raw = err instanceof Error ? err.message : "processing failed";
            const message = job.kind === PLATES_JOB ? "plate read failed" : raw;
            const delayMs = Math.min(15 * 60 * 1000, 2000 * 2 ** Math.max(0, job.attempts - 1));
            const retryAt = new Date(deps.now().getTime() + delayMs).toISOString();
            const isFinal = job.attempts >= job.maxAttempts;
            const target = await deps.store.getAssetById(job.assetId);
            if (step) {
                // GPS, playback, plate, distance and analysis reads leave the original in place.
                if (target && isHeldForProcessing(target)) {
                    await markStep(deps, job.assetId, step, isFinal ? failedState(job.kind) : "retrying");
                }
                if (job.kind === GPS_JOB && isFinal) console.error("gps extraction failed", job.assetId, message);
                if (job.kind === DISTANCE_JOB && isFinal) {
                    console.error("distance estimate failed", job.assetId, message);
                }
                if (job.kind === ANALYSIS_JOB && isFinal) {
                    console.error("video analysis failed", job.assetId, message);
                }
            } else if (isFinal && target && isHeldCheck(job, target)) {
                await markCheckFailed(deps, job.assetId, message.slice(0, 500));
            }
            await deps.store.failJob(job.id, message.slice(0, 500), deps.now().toISOString(), retryAt, WORKER_ID);
            if (isFinal && !step && !(target && isHeldCheck(job, target))) {
                await deps.store.updateAsset(
                    job.assetId,
                    { status: "failed", error: message.slice(0, 500) },
                    deps.now().toISOString(),
                );
                await deps.store.insertNotification({
                    id: randomUUID(),
                    userId: job.userId,
                    kind: "asset.failed",
                    payload: { assetId: job.assetId },
                    readAt: null,
                    createdAt: deps.now().toISOString(),
                });
            }
        } finally {
            clearInterval(heartbeat);
        }
        await settleProcessing(deps);
    }
    return ran;
}

/** A check that runs again on an asset that is already ready keeps it ready. */
function isHeldCheck(job: JobRow, asset: AssetRow): boolean {
    return job.kind !== "render" && asset.status === "processing" && waitsForAllSteps(asset);
}

async function gpsJob(deps: Deps, job: JobRow): Promise<ProcessingStepState> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (!asset || !canRunFollowUp(asset)) return "skipped";
    await storeGps(deps, asset);
    const stored = await deps.store.getAssetById(asset.id);
    if (!stored) return "skipped";
    if (stored.hasGps) {
        await dropSiblingOverlayTracks(deps, stored, fileGps(deps));
        return "done";
    }
    // The GPS step stays open until the overlay was read.
    return (await enqueueOverlayGps(deps, stored)) ? "waiting" : "skipped";
}

function fileGps(deps: Deps): FileGps {
    return {
        async refresh(asset) {
            await storeGps(deps, asset, recheckStoredTelemetry);
            return (await deps.store.gpsPoints(asset.id)).length > 0;
        },
        async has(asset) {
            if ((await sidecarPoints(deps, asset)).length > 0) return true;
            return (await recheckStoredTelemetry(deps, asset)).points.length > 0;
        },
        async store(asset, points) {
            await writePoints(deps, [asset], points, []);
            if (points.length === 0 && isHeldForProcessing(asset)) await markStep(deps, asset.id, "gps", "skipped");
        },
    };
}

/** Queues the steps that follow the file check. Steps already settled stay as they are. */
async function queueFollowUps(deps: Deps, asset: AssetRow, hasTools: boolean): Promise<void> {
    const steps = asset.processingSteps ?? {};
    const skipped: ProcessingSteps = {};
    const now = deps.now().toISOString();
    if (!isSettled(steps.gps)) await deps.store.enqueueJob(queuedJob(asset, GPS_JOB, GPS_ATTEMPTS, now));
    if (!isSettled(steps.playback)) {
        if (asset.playbackStorageKey) skipped.playback = "done";
        else if (!hasTools || !playbackProfile(asset)) skipped.playback = "skipped";
        else await enqueuePlayback(deps, asset);
    }
    if (!isSettled(steps.plates)) {
        if (!hasTools) skipped.plates = "skipped";
        else await enqueuePlates(deps, asset);
    }
    if (!isSettled(steps.distance)) {
        if (!hasTools || !(await enqueueDistance(deps, asset))) skipped.distance = "skipped";
    }
    if (!isSettled(steps.analysis)) {
        if (!hasTools || !(await enqueueAnalysis(deps, asset))) skipped.analysis = "skipped";
    }
    if (Object.keys(skipped).length > 0) await deps.store.setProcessingSteps(asset.id, skipped, "merge");
}

async function processJob(deps: Deps, assetId: string): Promise<void> {
    const asset = await deps.store.getAssetById(assetId);
    if (!asset) throw new Error("asset missing");
    const isHeld = asset.status === "processing" && waitsForAllSteps(asset);
    if (isHeld) {
        await deps.store.setProcessingSteps(asset.id, { ...initialSteps(), ...asset.processingSteps }, "replace");
        await markStep(deps, asset.id, "probe", "running");
    }
    const probeMs = startStepClock(deps);
    const head = await deps.storage.head(asset.storageKey);
    if (!head) throw new Error("object missing");
    if (head.size !== asset.byteSize) throw new Error("stored size does not match the upload");
    const sha256 = await deps.storage.sha256(asset.storageKey);
    const duplicate = await storedOriginalForHash(deps, asset, sha256);
    if (duplicate) {
        await discardDuplicateAsset(deps, asset);
        return;
    }
    let durationSec: number | null = null;
    let width: number | null = null;
    let height: number | null = null;
    let posterStorageKey: string | null = null;
    const hasTools = isHeld ? await hasMediaTools() : true;
    if (asset.contentType.startsWith("video/")) {
        const media = await mediaInput(deps, asset.storageKey);
        const probe = await probeMedia(media);
        durationSec = probe?.durationSec ?? null;
        width = probe?.width ?? null;
        height = probe?.height ?? null;
        if (isHeld) {
            await deps.store.setProcessingSteps(
                asset.id,
                { probe: probe ? "done" : hasTools ? "failed" : "skipped", poster: "running" },
                "merge",
                probe ? { probe: probeMs() } : {},
            );
        }
        const posterMs = startStepClock(deps);
        const poster = await posterJpeg(media);
        if (poster) {
            posterStorageKey = `${asset.storageKey}.poster.jpg`;
            await deps.storage.put(posterStorageKey, poster, "image/jpeg");
        }
        if (isHeld) {
            await finishStep(deps, asset.id, "poster", poster ? "done" : hasTools ? "failed" : "skipped", posterMs());
        }
    }
    const recordedAt = asset.recordedAt ?? (await recordingIsoFromName(asset.filename));
    const channel = asset.channel ?? channelFromFilename(asset.filename);
    await deps.store.updateAsset(
        asset.id,
        {
            status: isHeld ? "processing" : "ready",
            sha256,
            durationSec,
            width,
            height,
            posterStorageKey,
            error: null,
            ...(recordedAt ? { recordedAt } : {}),
            ...(channel ? { channel } : {}),
        },
        deps.now().toISOString(),
    );
    if (isHeld) {
        const checked = await deps.store.getAssetById(asset.id);
        if (checked) await queueFollowUps(deps, checked, hasTools);
        return;
    }
    await deps.store.insertNotification({
        id: randomUUID(),
        userId: asset.userId,
        kind: "asset.ready",
        payload: { assetId: asset.id, filename: asset.filename },
        readAt: null,
        createdAt: deps.now().toISOString(),
    });
    try {
        await storeGps(deps, asset);
        if (asset.kind === "sidecar") await rereadHeldGps(deps, asset);
        const examined = await deps.store.getAssetById(asset.id);
        if (examined && !examined.hasGps) await enqueueOverlayGps(deps, examined);
    } catch (err) {
        // A missing track still leaves the recording pending. The file itself is intact.
        console.error("gps extraction failed", asset.id, err instanceof Error ? err.message : "error");
    }
    const ready = await deps.store.getAssetById(asset.id);
    if (ready) {
        await enqueuePlates(deps, ready);
        await enqueuePlayback(deps, ready);
        await enqueueDistance(deps, ready);
    }
}

/** A GPS file that arrives after a held recording's GPS step makes that step run again. */
async function rereadHeldGps(deps: Deps, sidecar: AssetRow): Promise<void> {
    for (const target of await gpsTargets(deps, sidecar)) {
        if (!isHeldForProcessing(target) || !canRunFollowUp(target)) continue;
        const state = target.processingSteps?.gps;
        if (state !== "skipped" && state !== "failed") continue;
        await deps.store.enqueueJob(queuedJob(target, GPS_JOB, GPS_ATTEMPTS, deps.now().toISOString()));
        await markStep(deps, target.id, "gps", "waiting");
    }
}

/** Cuts an approved clip from its original on the worker, blurring boxes when given. */
async function renderJob(deps: Deps, job: JobRow): Promise<void> {
    const payload = readRenderPayload(job.payload);
    if (!payload) throw new Error("invalid render payload");
    const target = await deps.store.getAssetById(job.assetId);
    if (!target) throw new Error("asset missing");
    const source = await deps.store.getAssetById(payload.sourceAssetId);
    if (!source || source.userId !== target.userId) throw new Error("source missing");
    if (payload.blur.length > 0) {
        await renderBlurredRange(
            deps,
            source.storageKey,
            target.storageKey,
            payload.startSec,
            payload.endSec,
            payload.blur,
        );
    } else if (payload.endSec == null) {
        await deps.storage.copy(source.storageKey, target.storageKey);
    } else {
        await streamCopyRange(deps, source.storageKey, target.storageKey, payload.startSec, payload.endSec);
    }
    const head = await deps.storage.head(target.storageKey);
    if (!head || head.size === 0) throw new Error("render produced no file");
    const sha256 = await deps.storage.sha256(target.storageKey);
    await deps.store.updateAsset(
        target.id,
        { status: "ready", byteSize: head.size, sha256, error: null },
        deps.now().toISOString(),
    );
    await deps.store.insertNotification({
        id: randomUUID(),
        userId: target.userId,
        kind: "asset.ready",
        payload: { assetId: target.id, filename: target.filename },
        readAt: null,
        createdAt: deps.now().toISOString(),
    });
    const ready = await deps.store.getAssetById(target.id);
    if (ready) {
        await enqueuePlates(deps, ready);
        await enqueuePlayback(deps, ready);
    }
    if ((await deps.store.gpsPoints(target.id)).length > 0) return;
    try {
        await storeGpsFromParent(deps, { ...target, status: "ready" });
    } catch (err) {
        console.error("gps for clip failed", target.id, err instanceof Error ? err.message : "error");
    }
}

const SIDECAR_LIMIT = 20 * 1024 * 1024;

/** Bump when the worker stores more per point, so older tracks are read again. */
const TELEMETRY_VERSION = 1;

export { backfillPlates };

/** Fills tracks that were never read or predate the current telemetry, then queues overlay reads. */
export async function backfillGps(deps: Deps): Promise<void> {
    const assets = await deps.store.listVideosNeedingGps(TELEMETRY_VERSION);
    for (const asset of assets) {
        try {
            await storeGps(deps, asset);
        } catch (err) {
            console.error("gps backfill failed", asset.id, err instanceof Error ? err.message : "error");
        }
    }
    await backfillOverlayGps(deps);
}

async function storeGps(
    deps: Deps,
    asset: AssetRow,
    readEmbedded: typeof extractStoredTelemetry = extractStoredTelemetry,
): Promise<void> {
    if (await storeGpsFromParent(deps, asset)) return;
    let points: GpsPoint[] = await sidecarPoints(deps, asset);
    let events: StoredEvent[] = [];
    let examinedVideo = false;
    if (points.length === 0 && asset.contentType.startsWith("video/")) {
        ({ points, events } = await readEmbedded(deps, asset));
        examinedVideo = true;
        // A GPS file that arrived during the read wins, as it would have before it.
        const late = await sidecarPoints(deps, asset);
        if (late.length > 0) {
            points = late;
            events = [];
        }
    }
    if (points.length === 0) {
        // A re-read keeps a track that came from elsewhere, e.g. the browser.
        const stored = await deps.store.gpsPoints(asset.id);
        if (stored.length > 0) points = stored;
    }
    const targets = await gpsTargets(deps, asset);
    if (targets.length === 0) return;
    if (points.length === 0 && !examinedVideo) return;
    await writePoints(deps, targets, points, events);
}

async function sidecarPoints(deps: Deps, asset: AssetRow): Promise<GpsPoint[]> {
    const chunks: Uint8Array[] = [];
    if (!asset.contentType.startsWith("video/")) {
        chunks.push(await readLimited(deps, asset.storageKey, SIDECAR_LIMIT));
    }
    if (asset.batchId) {
        const siblings = await deps.store.assetsInBatch(asset.userId, asset.batchId);
        for (const sibling of siblings) {
            if (sibling.id === asset.id || sibling.kind !== "sidecar") continue;
            // An unfinished upload has no stored object yet.
            if (sibling.status === "uploading") continue;
            chunks.push(await readLimited(deps, sibling.storageKey, SIDECAR_LIMIT));
        }
    }
    return chunks.flatMap((chunk) => parseGpsText(chunk));
}

/**
 * ffmpeg drops the camera's GPS boxes when it cuts, so an approved clip takes
 * its range of the original's track (see clipTrackFromParent for a stored,
 * GPS-synced clip track). The clip starts `recordedAt` later than the
 * original. False when there is no parent track to cut from.
 */
async function storeGpsFromParent(deps: Deps, asset: AssetRow): Promise<boolean> {
    if (asset.kind !== "export" || !asset.parentAssetId) return false;
    const parent = await deps.store.getAssetById(asset.parentAssetId);
    if (!parent || parent.userId !== asset.userId) return false;
    const parentPoints = await deps.store.gpsPoints(parent.id);
    if (parentPoints.length === 0) return false;
    const parentStart = parent.recordedAt ? Date.parse(parent.recordedAt) : Number.NaN;
    const clipStart = asset.recordedAt ? Date.parse(asset.recordedAt) : Number.NaN;
    const startSec =
        Number.isFinite(parentStart) && Number.isFinite(clipStart) ? Math.max(0, (clipStart - parentStart) / 1000) : 0;
    const endSec = asset.durationSec != null && asset.durationSec > 0 ? startSec + asset.durationSec : null;
    const points = clipTrackFromParent(parentPoints, startSec, endSec, await deps.store.gpsPoints(asset.id));
    if (points.length === 0) return false;
    await writePoints(deps, [asset], points, []);
    return true;
}

async function writePoints(deps: Deps, targets: AssetRow[], points: GpsPoint[], events: StoredEvent[]): Promise<void> {
    const distanceM = points.length > 0 ? trackDistanceM(points) : null;
    const maxSpeedMps = maxMeasuredSpeedMps(points);
    const now = deps.now().toISOString();
    for (const target of targets) {
        const recordedAt = target.recordedAt ?? (await recordingIsoFromName(target.filename));
        if (recordedAt && !target.recordedAt) {
            await deps.store.updateAsset(target.id, { recordedAt }, now);
            target.recordedAt = recordedAt;
        }
        await deps.store.upsertGpsSummary({
            id: randomUUID(),
            userId: target.userId,
            assetId: target.id,
            pointCount: points.length,
            startedAt: recordedAt,
            endedAt: null,
            distanceM,
            maxSpeedMps,
            createdAt: now,
            points,
            telemetryVersion: TELEMETRY_VERSION,
        });
        await storeEvents(deps, target, events, now);
    }
}

/** Detected events feed the editor chart; reviewer-saved events are never replaced. */
async function storeEvents(deps: Deps, target: AssetRow, events: StoredEvent[], now: string): Promise<void> {
    if (events.length === 0) return;
    const overlay = target.overlay && typeof target.overlay === "object" ? target.overlay : {};
    if (Array.isArray((overlay as { events?: unknown }).events)) return;
    await deps.store.updateAsset(target.id, { overlay: { ...overlay, events } }, now);
}

/** Fills recorded_at from the dashcam filename for videos that still lack it. */
export async function backfillRecordedAt(deps: Deps): Promise<void> {
    const missing = await deps.store.listVideosMissingRecordedAt();
    for (const asset of missing) {
        try {
            const recordedAt = await recordingIsoFromName(asset.filename);
            if (!recordedAt) continue;
            await deps.store.updateAsset(asset.id, { recordedAt }, deps.now().toISOString());
        } catch (err) {
            console.error("recorded-at backfill failed", asset.id, err instanceof Error ? err.message : "error");
        }
    }
}

/** Fills channel from the dashcam filename for videos that still lack it. */
export async function backfillChannel(deps: Deps): Promise<void> {
    const missing = await deps.store.listVideosMissingChannel();
    for (const asset of missing) {
        try {
            const channel = channelFromFilename(asset.filename);
            if (!channel) continue;
            await deps.store.updateAsset(asset.id, { channel }, deps.now().toISOString());
        } catch (err) {
            console.error("channel backfill failed", asset.id, err instanceof Error ? err.message : "error");
        }
    }
}

/** Creates posters for ready videos that were processed without a readable media path. */
export async function backfillPosters(deps: Deps): Promise<void> {
    const missing = await deps.store.listVideosMissingPoster();
    for (const asset of missing) {
        try {
            const media = await mediaInput(deps, asset.storageKey);
            const poster = await posterJpeg(media);
            if (!poster) continue;
            const posterStorageKey = `${asset.storageKey}.poster.jpg`;
            await deps.storage.put(posterStorageKey, poster, "image/jpeg");
            const probe = await probeMedia(media);
            await deps.store.updateAsset(
                asset.id,
                {
                    posterStorageKey,
                    ...(probe?.durationSec != null ? { durationSec: probe.durationSec } : {}),
                    ...(probe?.width != null ? { width: probe.width } : {}),
                    ...(probe?.height != null ? { height: probe.height } : {}),
                },
                deps.now().toISOString(),
            );
        } catch (err) {
            console.error("poster backfill failed", asset.id, err instanceof Error ? err.message : "error");
        }
    }
}

async function mediaInput(deps: Deps, storageKey: string): Promise<string> {
    const local = deps.storage.localPath ? await deps.storage.localPath(storageKey) : null;
    if (local) return local;
    return deps.storage.presignGet(storageKey, 300);
}

async function recordingIsoFromName(filename: string): Promise<string | null> {
    try {
        const date = await recordingTimeFromFilename(filename);
        return date ? date.toISOString() : null;
    } catch {
        // Filename clock is optional metadata — never fail the ingest job for it.
        return null;
    }
}

async function gpsTargets(deps: Deps, asset: AssetRow): Promise<AssetRow[]> {
    if (asset.contentType.startsWith("video/") && (asset.kind === "original" || asset.kind === "export"))
        return [asset];
    if (!asset.batchId) return [];
    const siblings = await deps.store.assetsInBatch(asset.userId, asset.batchId);
    const videos = siblings.filter((row) => row.kind === "original" && row.contentType.startsWith("video/"));
    return videos.length > 0 ? videos : [];
}

async function readLimited(deps: Deps, key: string, maxBytes: number): Promise<Uint8Array> {
    const opened = await deps.storage.open(key);
    const reader = opened.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
        const step = await reader.read();
        if (step.done) break;
        if (!step.value) continue;
        const room = maxBytes - total;
        const slice = step.value.byteLength > room ? step.value.subarray(0, room) : step.value;
        chunks.push(slice);
        total += slice.byteLength;
        if (step.value.byteLength > room) break;
    }
    await reader.cancel().catch(() => undefined);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

async function expireUploads(deps: Deps, now: string): Promise<void> {
    const expired = await deps.store.listExpiredUploads(now);
    for (const upload of expired) {
        try {
            const asset = await deps.store.getAssetById(upload.assetId);
            if (asset) await deps.storage.abortMultipart(asset.storageKey, upload.s3UploadId);
        } catch {
            // The multipart upload may already be gone. The row still has to close.
        }
        await deps.store.abortUpload(upload.userId, upload.id, now);
    }
}
