import { randomUUID } from "node:crypto";
import { type CaptureGroup, captureGroups, channelOf } from "./capture-groups.js";
import type { Deps } from "./deps.js";
import { acceptUpload, safeFilename } from "./files.js";
import {
    type AssetRow,
    type JobRow,
    PROCESSING_STEPS,
    type ProcessingStep,
    type ProcessingSteps,
    type ProcessingStepState,
} from "./store/types.js";

export const INGEST_JOB = "ingest";
export const GPS_JOB = "gps";
/** Reads coordinates burned into the picture when the file has no GPS. Part of the GPS step. */
export const OVERLAY_GPS_JOB = "overlay-gps";

/** How long an announced upload queue holds a capture without a sign of life. */
export const UPLOAD_BATCH_LEASE_MS = 10 * 60 * 1000;

/** A retry sets `processing` just before it queues the job; leave that gap alone. */
const ORPHAN_GRACE_MS = 60_000;

const MAX_EXPECTED_FILES = 5000;

const JOB_STEPS: Record<string, ProcessingStep> = {
    [GPS_JOB]: "gps",
    [OVERLAY_GPS_JOB]: "gps",
    playback: "playback",
    plates: "plates",
    distance: "distance",
    analysis: "analysis",
};

export function stepOfJob(kind: string): ProcessingStep | null {
    return JOB_STEPS[kind] ?? null;
}

/** Uploaded recordings stay in `processing` until every step has finished. */
export function waitsForAllSteps(asset: AssetRow): boolean {
    return asset.kind === "original" && asset.contentType.startsWith("video/");
}

/** True while a recording is held back for its processing steps. */
export function isHeldForProcessing(asset: AssetRow): boolean {
    return asset.status === "processing" && asset.processingSteps != null;
}

/** GPS, playback, plate, distance and analysis jobs run on ready assets and on held ones past their check. */
export function canRunFollowUp(asset: AssetRow): boolean {
    return asset.status === "ready" || (isHeldForProcessing(asset) && asset.error == null);
}

export function initialSteps(): ProcessingSteps {
    return Object.fromEntries(PROCESSING_STEPS.map((step) => [step, "waiting"]));
}

export function isSettled(state: ProcessingStepState | undefined): boolean {
    return state === "done" || state === "skipped" || state === "failed";
}

export function failedSteps(asset: AssetRow): ProcessingStep[] {
    const steps = asset.processingSteps;
    return steps ? PROCESSING_STEPS.filter((step) => steps[step] === "failed") : [];
}

/** `durationMs` on an open step is the time its earlier jobs took. */
export async function markStep(
    deps: Deps,
    assetId: string,
    step: ProcessingStep,
    state: ProcessingStepState,
    durationMs?: number,
): Promise<void> {
    await deps.store.setProcessingSteps(
        assetId,
        { [step]: state },
        "merge",
        durationMs === undefined ? {} : { [step]: durationMs },
    );
}

/** Returns a function that reads the milliseconds spent on a step, `earlierMs` included. */
export function startStepClock(deps: Deps, earlierMs = 0): () => number {
    const startedAt = deps.now().getTime();
    // The wall clock can be set back while a step runs.
    return () => earlierMs + Math.max(0, deps.now().getTime() - startedAt);
}

/**
 * Time the step of `job` has taken in its earlier jobs. Only the overlay read
 * continues a step; a retry measures the attempt that succeeds.
 */
export function earlierStepMs(asset: AssetRow, job: JobRow): number | undefined {
    return job.kind === OVERLAY_GPS_JOB ? asset.processingDurations?.gps : undefined;
}

/** Records the outcome of measured work. The time counts toward a step that is done or continues later. */
export async function finishStep(
    deps: Deps,
    assetId: string,
    step: ProcessingStep,
    state: ProcessingStepState,
    durationMs: number,
): Promise<void> {
    const isMeasured = state === "done" || state === "waiting";
    await markStep(deps, assetId, step, state, isMeasured ? durationMs : undefined);
}

/** Records that the file check gave up. The capture leaves processing together. */
export async function markCheckFailed(deps: Deps, assetId: string, error: string): Promise<void> {
    const steps: ProcessingSteps = Object.fromEntries(PROCESSING_STEPS.map((step) => [step, "skipped"]));
    await deps.store.updateAsset(assetId, { error }, deps.now().toISOString());
    await deps.store.setProcessingSteps(assetId, { ...steps, probe: "failed" }, "replace");
}

export function queuedJob(asset: AssetRow, kind: string, maxAttempts: number, now: string): JobRow {
    return {
        id: randomUUID(),
        userId: asset.userId,
        assetId: asset.id,
        kind,
        status: "queued",
        attempts: 0,
        maxAttempts,
        runAfter: now,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        payload: {},
    };
}

/** Stores the files still queued in the browser. Names the server would refuse are dropped. */
export async function announceUploadBatch(
    deps: Deps,
    userId: string,
    batchId: string,
    expected: unknown,
): Promise<void> {
    if (!Array.isArray(expected)) return;
    const names = new Set<string>();
    for (const raw of expected.slice(0, MAX_EXPECTED_FILES)) {
        const name = typeof raw === "string" ? safeFilename(raw) : null;
        if (name && acceptUpload(name, "application/octet-stream")) names.add(name);
    }
    await deps.store.putUploadBatch({
        userId,
        batchId,
        expected: [...names],
        expiresAt: new Date(deps.now().getTime() + UPLOAD_BATCH_LEASE_MS).toISOString(),
    });
}

function isActive(job: JobRow): boolean {
    return job.status === "queued" || job.status === "running";
}

function isVideoName(filename: string): boolean {
    return acceptUpload(filename, "application/octet-stream")?.startsWith("video/") ?? false;
}

interface BatchHold {
    /** Stand-ins for the videos of the batch still to be uploaded. */
    expected: AssetRow[];
    /** A GPS file of the batch is still to come or being read. */
    hasOpenSidecar: boolean;
}

async function batchHold(deps: Deps, sample: AssetRow, batchId: string): Promise<BatchHold> {
    const hold: BatchHold = { expected: [], hasOpenSidecar: false };
    const rows = await deps.store.assetsInBatch(sample.userId, batchId);
    const arrived = new Set<string>();
    for (const row of rows) {
        if (row.status === "uploading") continue;
        arrived.add(row.filename);
        if (row.kind === "sidecar" && row.status === "processing") hold.hasOpenSidecar = true;
    }
    const batch = await deps.store.getUploadBatch(sample.userId, batchId, deps.now().toISOString());
    for (const filename of batch?.expected ?? []) {
        if (arrived.has(filename)) continue;
        if (!isVideoName(filename)) {
            hold.hasOpenSidecar = true;
            continue;
        }
        hold.expected.push({
            ...sample,
            id: `expected:${sample.userId}:${batchId}:${filename}`,
            filename,
            recordedAt: null,
            channel: null,
            durationSec: null,
            batchId,
        });
    }
    return hold;
}

interface HeldGroup {
    key: string;
    members: AssetRow[];
    isWaitingForUpload: boolean;
}

async function heldGroups(deps: Deps, assets: AssetRow[]): Promise<HeldGroup[]> {
    const holds = new Map<string, BatchHold>();
    const holdKey = (asset: AssetRow): string => `${asset.userId}:${asset.batchId}`;
    for (const asset of assets) {
        if (!asset.batchId || holds.has(holdKey(asset))) continue;
        holds.set(holdKey(asset), await batchHold(deps, asset, asset.batchId));
    }
    const expected = [...holds.values()].flatMap((hold) => hold.expected);
    const expectedIds = new Set(expected.map((asset) => asset.id));
    const groups: HeldGroup[] = [];
    for (const group of captureGroups([...assets, ...expected])) {
        const members = group.members.filter((asset) => !expectedIds.has(asset.id));
        if (members.length === 0) continue;
        groups.push({
            key: `capture:${members[0]!.id}`,
            members,
            isWaitingForUpload:
                members.length < group.members.length ||
                members.some((asset) => holds.get(holdKey(asset))?.hasOpenSidecar),
        });
    }
    return groups;
}

function jobsByAsset(jobs: JobRow[]): Map<string, JobRow[]> {
    const map = new Map<string, JobRow[]>();
    for (const job of jobs) {
        const list = map.get(job.assetId);
        if (list) list.push(job);
        else map.set(job.assetId, [job]);
    }
    return map;
}

function latestJob(jobs: JobRow[], kind: string): JobRow | undefined {
    return jobs.filter((job) => job.kind === kind).at(-1);
}

/**
 * Brings stored steps in line with finished jobs. Covers a worker that stopped
 * between finishing a job and recording its step.
 */
function repairedSteps(asset: AssetRow, jobs: JobRow[]): ProcessingSteps {
    const steps: ProcessingSteps = { ...initialSteps(), ...asset.processingSteps };
    for (const step of new Set(Object.values(JOB_STEPS))) {
        if (isSettled(steps[step])) continue;
        const job = jobs.filter((item) => JOB_STEPS[item.kind] === step).at(-1);
        if (job?.status === "succeeded") steps[step] = "done";
        else if (job?.status === "failed") steps[step] = failedState(job.kind);
    }
    return steps;
}

/** A failed overlay read leaves the recording without GPS, as if it had none. */
export function failedState(kind: string): ProcessingStepState {
    return kind === OVERLAY_GPS_JOB ? "skipped" : "failed";
}

/**
 * Releases every capture whose cameras have finished all their steps. Also
 * restarts recordings left in `processing` without a job. Safe to repeat.
 */
export async function settleProcessing(deps: Deps): Promise<void> {
    const held = (await deps.store.listProcessingAssets()).filter(waitsForAllSteps);
    if (held.length === 0) return;
    const jobs = jobsByAsset(await deps.store.listJobsForAssets(held.map((asset) => asset.id)));
    const now = deps.now().toISOString();
    const finished = new Set<string>();
    for (const asset of held) {
        const own = jobs.get(asset.id) ?? [];
        if (own.some(isActive)) continue;
        if (await settleAsset(deps, asset, own, now)) finished.add(asset.id);
    }
    if (finished.size === 0) return;
    for (const group of await heldGroups(deps, held)) {
        if (group.isWaitingForUpload || !group.members.every((asset) => finished.has(asset.id))) continue;
        const released = await deps.store.releaseProcessingAssets(
            group.members.map((asset) => asset.id),
            now,
        );
        for (const asset of released) {
            await deps.store.insertNotification({
                id: randomUUID(),
                userId: asset.userId,
                kind: asset.status === "failed" ? "asset.failed" : "asset.ready",
                payload:
                    asset.status === "failed" ? { assetId: asset.id } : { assetId: asset.id, filename: asset.filename },
                readAt: null,
                createdAt: now,
            });
        }
    }
}

/** True when an asset without active jobs has nothing left to do. */
async function settleAsset(deps: Deps, asset: AssetRow, jobs: JobRow[], now: string): Promise<boolean> {
    if (asset.processingSteps && asset.error != null) return true;
    const check = latestJob(jobs, INGEST_JOB);
    const isOrphan = Date.parse(now) - Date.parse(asset.updatedAt) >= ORPHAN_GRACE_MS;
    if (check?.status === "failed") {
        if (!isOrphan) return false;
        await markCheckFailed(deps, asset.id, check.lastError ?? "processing failed");
        return true;
    }
    if (!asset.processingSteps || check?.status !== "succeeded") {
        if (isOrphan) await deps.store.enqueueJob(queuedJob(asset, INGEST_JOB, 5, now));
        return false;
    }
    const steps = repairedSteps(asset, jobs);
    if (!PROCESSING_STEPS.every((step) => isSettled(steps[step]))) {
        // The check finished without queuing a step; running it again fills the gap.
        await deps.store.enqueueJob(queuedJob(asset, INGEST_JOB, 5, now));
        return false;
    }
    const before = asset.processingSteps;
    if (PROCESSING_STEPS.some((step) => before[step] !== steps[step])) {
        await deps.store.setProcessingSteps(asset.id, steps, "replace");
    }
    return true;
}

export interface ProcessingView {
    id: string;
    filename: string;
    byteSize: number;
    status: AssetRow["status"];
    channel: string | null;
    /** Shared by the cameras of one capture. */
    group: string;
    /** What a finished camera still waits for. */
    waitingFor: "cameras" | "upload" | null;
    /** `durationMs` is present only for a done step whose duration is known. */
    steps: { step: ProcessingStep; state: ProcessingStepState; durationMs?: number }[];
}

function viewOf(asset: AssetRow, group: string, waitingFor: ProcessingView["waitingFor"]): ProcessingView {
    const stored = asset.processingSteps ?? (asset.status === "processing" ? initialSteps() : null);
    return {
        id: asset.id,
        filename: asset.filename,
        byteSize: asset.byteSize,
        status: asset.status,
        channel: channelOf(asset),
        group,
        waitingFor,
        steps: stored
            ? PROCESSING_STEPS.filter((step) => asset.status === "processing" || stored[step] !== undefined).map(
                  (step) => {
                      const state = stored[step] ?? "waiting";
                      const durationMs = asset.processingDurations?.[step];
                      return state === "done" && typeof durationMs === "number"
                          ? { step, state, durationMs }
                          : { step, state };
                  },
              )
            : [],
    };
}

function isOwnWorkDone(asset: AssetRow): boolean {
    const steps = asset.processingSteps;
    return steps != null && PROCESSING_STEPS.every((step) => isSettled(steps[step]));
}

/** Held recordings of one account, plus the requested ones that have finished since. */
export async function listProcessing(deps: Deps, userId: string, ids: string[]): Promise<ProcessingView[]> {
    const held = (await deps.store.listProcessingAssets(userId)).filter(waitsForAllSteps);
    const views: ProcessingView[] = [];
    for (const group of await heldGroups(deps, held)) {
        for (const asset of group.members) {
            const waitingFor = !isOwnWorkDone(asset)
                ? null
                : group.members.some((member) => !isOwnWorkDone(member))
                  ? "cameras"
                  : group.isWaitingForUpload
                    ? "upload"
                    : null;
            views.push(viewOf(asset, group.key, waitingFor));
        }
    }
    const seen = new Set(held.map((asset) => asset.id));
    const finished: AssetRow[] = [];
    for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const asset = await deps.store.getAsset(userId, id);
        if (asset) finished.push(asset);
    }
    const groupOf = new Map<string, CaptureGroup>();
    for (const group of captureGroups(finished)) {
        for (const member of group.members) groupOf.set(member.id, group);
    }
    for (const asset of finished) views.push(viewOf(asset, groupOf.get(asset.id)!.key, null));
    return views;
}
