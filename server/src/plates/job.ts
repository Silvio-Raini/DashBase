import { randomUUID } from "node:crypto";
import type { Deps } from "../deps.js";
import { canRunFollowUp } from "../processing-state.js";
import type { AssetRow, JobRow } from "../store/types.js";
import { localPlateReader } from "./read.js";
import { PLATES_JOB, PLATES_VERSION } from "./types.js";

export async function enqueuePlates(deps: Deps, asset: AssetRow): Promise<void> {
    if (!asset.contentType.startsWith("video/")) return;
    if (asset.kind !== "original" && asset.kind !== "export") return;
    const now = deps.now().toISOString();
    await deps.store.enqueueJob({
        id: randomUUID(),
        userId: asset.userId,
        assetId: asset.id,
        kind: PLATES_JOB,
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        runAfter: now,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        payload: {},
    });
}

/** Queues originals whose plate scan is missing or older than the current reader. */
export async function backfillPlates(deps: Deps): Promise<void> {
    for (const asset of await deps.store.listVideosNeedingPlates(PLATES_VERSION)) {
        await enqueuePlates(deps, asset);
    }
}

export async function platesJob(deps: Deps, job: JobRow): Promise<void> {
    const asset = await deps.store.getAssetById(job.assetId);
    if (asset == null) return;
    if (!canRunFollowUp(asset) || !asset.contentType.startsWith("video/")) return;
    const path = await mediaPath(deps, asset.storageKey);
    const reader = deps.plates ?? localPlateReader;
    let readings: Awaited<ReturnType<typeof reader.readOriginal>>;
    try {
        readings = await reader.readOriginal({
            path,
            durationSec: asset.durationSec,
            width: asset.width,
            height: asset.height,
        });
    } catch {
        throw new Error("plate read failed");
    }
    await deps.store.replaceAutomaticPlateReadings(
        asset.userId,
        asset.id,
        readings,
        PLATES_VERSION,
        deps.now().toISOString(),
    );
}

async function mediaPath(deps: Deps, storageKey: string): Promise<string> {
    const local = deps.storage.localPath ? await deps.storage.localPath(storageKey) : null;
    if (local) return local;
    return deps.storage.presignGet(storageKey, 300);
}
