import { hasAccelData } from "../events.js";
import { isValidGpsFix, recordsHaveGps } from "../parser.js";
import { dispatchParseVideoEmbeddedGps } from "../parsers/registry.js";
import type { GpsRecord } from "../parsers/types.js";
import { tripAllCandidates, type VideoCandidate } from "../trips.js";
import { applyRegroup } from "../ui/apply-regroup.js";
import { state } from "../ui/state.js";
import { vendorFileKey } from "../vendor-file-key.js";
import { api } from "./api.js";
import { downloadCloudAsset } from "./cloud-opfs.js";
import {
    cloudPointsHaveAccel,
    recordsFromCloudPoints,
    trimRecordsToVideo,
    type CloudGpsPoint,
} from "./cloud-gps-points.js";

export type { CloudGpsPoint, CloudOverlayEvent } from "./cloud-gps-points.js";
export { clipTripEvents, clipTripGpsPoints } from "./cloud-gps-points.js";

interface CloudGpsAsset {
    id: string;
    filename: string;
    byteSize: number;
    contentType?: string;
    hasGps?: boolean;
    parentAssetId?: string | null;
    durationSec?: number | null;
    overlay?: { trimStartSec?: number; trimEndSec?: number | null };
}

/**
 * Prefer embedded GPS when it still carries accelerometer data (events).
 * Thin API tracks (lat/lon only) are replaced from the original file when a
 * parent recording still has the dashcam telemetry.
 */
export async function hydrateCloudGps(assets: readonly CloudGpsAsset[]): Promise<void> {
    let changed = false;
    for (const asset of assets) {
        const candidate = findCandidate(asset.filename, asset.byteSize);
        if (!candidate) continue;

        if (recordsHaveGps(candidate.records) && hasAccelData(candidate.records)) {
            const trimmed = trimRecordsToVideo(
                candidate.records,
                candidate.startUtc,
                candidate.durationSec,
            );
            if (trimmed.length !== candidate.records.length) {
                candidate.records = trimmed;
                changed = true;
            }
            continue;
        }

        const fromOriginal = await recordsFromOriginalFile(asset, candidate);
        if (fromOriginal && fromOriginal.length > 0) {
            candidate.records = fromOriginal;
            changed = true;
            continue;
        }

        if (!asset.hasGps) {
            if (!recordsHaveGps(candidate.records)) continue;
            const trimmed = trimRecordsToVideo(
                candidate.records,
                candidate.startUtc,
                candidate.durationSec,
            );
            if (trimmed.length === candidate.records.length) continue;
            candidate.records = trimmed;
            changed = true;
            continue;
        }

        let points: CloudGpsPoint[] = [];
        try {
            const body = await api<{ points: CloudGpsPoint[] }>(`/api/assets/${asset.id}/gps`);
            points = Array.isArray(body.points) ? body.points : [];
        } catch {
            continue;
        }
        if (points.length === 0) continue;
        if (recordsHaveGps(candidate.records) && !cloudPointsHaveAccel(points)) {
            const trimmed = trimRecordsToVideo(
                candidate.records,
                candidate.startUtc,
                candidate.durationSec,
            );
            if (trimmed.length !== candidate.records.length) {
                candidate.records = trimmed;
                changed = true;
            }
            continue;
        }
        candidate.records = recordsFromCloudPoints(points, {
            startUtc: candidate.startUtc,
            durationSec: candidate.durationSec,
            mp4Filename: candidate.file.name,
            videoKey: vendorFileKey(candidate),
            assetId: asset.id,
        });
        changed = true;
    }
    if (!changed) return;
    applyRegroup(state.trips.flatMap((trip) => tripAllCandidates(trip)));
}

async function recordsFromOriginalFile(
    asset: CloudGpsAsset,
    candidate: VideoCandidate,
): Promise<GpsRecord[] | null> {
    const sourceId = asset.parentAssetId;
    if (!sourceId) return null;
    let source: {
        id: string;
        filename: string;
        byteSize: number;
        contentType?: string;
        status?: string;
    };
    try {
        const body = await api<{ asset: typeof source }>(`/api/assets/${sourceId}`);
        source = body.asset;
    } catch {
        return null;
    }
    if (source.status && source.status !== "ready") return null;
    let file: File;
    try {
        file = await downloadCloudAsset(source);
    } catch {
        return null;
    }
    const parsed = await dispatchParseVideoEmbeddedGps([
        {
            file: { file, relativePath: source.filename },
            role: "video",
            sidecarId: null,
            sidecarMp4: null,
            logExtractorId: null,
        },
    ]);
    if (parsed.records.length === 0) return null;
    const trimStart = asset.overlay?.trimStartSec ?? 0;
    const duration =
        candidate.durationSec > 0 ? candidate.durationSec : (asset.durationSec ?? 0);
    const origin =
        parsed.records.find((record) => isValidGpsFix(record))?.unixSeconds ??
        parsed.records[0]?.unixSeconds;
    if (origin == null) return null;
    const windowEnd = duration > 0 ? trimStart + duration : Number.POSITIVE_INFINITY;
    const key = vendorFileKey(candidate);
    const records: GpsRecord[] = [];
    for (const record of parsed.records) {
        const hasAccel =
            Math.abs(record.accelXg) > 0.001 ||
            Math.abs(record.accelYg) > 0.001 ||
            Math.abs(record.accelZg) > 0.001;
        if (!isValidGpsFix(record) && !hasAccel) continue;
        const t = record.unixSeconds - origin;
        if (t < trimStart - 0.05 || t > windowEnd + 0.05) continue;
        records.push({
            ...record,
            unixSeconds: candidate.startUtc + (t - trimStart),
            mp4Filename: candidate.file.name,
            videoKey: key,
        });
    }
    return records.length > 0 ? records : null;
}

function findCandidate(filename: string, byteSize: number): VideoCandidate | null {
    const key = `${filename}|${byteSize}`;
    for (const trip of state.trips) {
        for (const candidate of tripAllCandidates(trip)) {
            if (`${candidate.file.name}|${candidate.file.size}` === key) return candidate;
        }
    }
    return null;
}
