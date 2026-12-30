// Thin cloud review session: the editor gets ready-made candidates built from
// API metadata and the server GPS track. Video streams from /content by HTTP
// Range, as the server's playback copy once it exists; nothing is downloaded
// or parsed on the client.

import type { Channel } from "../parsers/types.js";
import { createRemoteSourceFile } from "../remote-source.js";
import type { Trip, VideoCandidate } from "../trips.js";
import { vendorFileKey } from "../vendor-file-key.js";
import { api } from "./api.js";
import { recordsFromCloudPoints, type CloudGpsPoint } from "./cloud-gps-points.js";

export interface CloudSessionAsset {
    id: string;
    filename: string;
    contentType: string;
    byteSize: number;
    durationSec?: number | null;
    width?: number | null;
    height?: number | null;
    recordedAt?: string | null;
    channel?: string | null;
    hasGps?: boolean;
    hasPoster?: boolean;
    /** The server made a lighter streaming copy; the original stays for downloads and renders. */
    hasPlayback?: boolean;
}

const CHANNELS: readonly Channel[] = ["front", "rear", "interior", "side"];

/** Server metadata is enough to place every recording on the timeline. */
export function canStreamCloudSession(assets: readonly CloudSessionAsset[]): boolean {
    return (
        assets.length > 0 &&
        assets.every(
            (asset) =>
                (asset.durationSec ?? 0) > 0 &&
                Number.isFinite(Date.parse(asset.recordedAt ?? "")) &&
                asset.contentType.startsWith("video/"),
        )
    );
}

export async function buildCloudSession(assets: readonly CloudSessionAsset[]): Promise<VideoCandidate[]> {
    const fingerprint = `cloud|${assets[0]?.id ?? ""}`;
    const channels = assignChannels(assets);
    const candidates = assets.map((asset, index) => remoteCandidate(asset, channels[index]!, fingerprint));
    // Sibling channels carry the same track; one copy feeds map and chart.
    const gpsIndex = assets.findIndex((asset) => asset.hasGps);
    if (gpsIndex >= 0) {
        const asset = assets[gpsIndex]!;
        const candidate = candidates[gpsIndex]!;
        const body = await api<{ points?: CloudGpsPoint[] }>(`/api/assets/${asset.id}/gps`);
        const points = Array.isArray(body.points) ? body.points : [];
        candidate.records = recordsFromCloudPoints(points, {
            startUtc: candidate.startUtc,
            durationSec: candidate.durationSec,
            mp4Filename: candidate.file.name,
            videoKey: vendorFileKey(candidate),
            assetId: asset.id,
        });
    }
    return candidates;
}

/** Reloads trip previews that already show this recording's poster. */
export function refreshCloudPoster(trips: readonly Trip[], assetId: string): void {
    const path = `/api/assets/${assetId}/poster`;
    const url = `${path}?v=${Date.now()}`;
    for (const trip of trips) {
        if (trip.previewDataUrl?.startsWith(path)) trip.previewDataUrl = url;
    }
    if (typeof document === "undefined") return;
    for (const img of document.querySelectorAll("img")) {
        if (img.src.includes(path)) img.src = url;
    }
}

/** Server posters replace client frame extraction for streamed trips. */
export function applyCloudPosters(trips: readonly Trip[], assets: readonly CloudSessionAsset[]): void {
    const posterByName = new Map<string, string>();
    for (const asset of assets) {
        if (asset.hasPoster) posterByName.set(asset.filename, `/api/assets/${asset.id}/poster`);
    }
    for (const trip of trips) {
        if (trip.previewDataUrl) continue;
        for (const frame of trip.frames) {
            const url = Object.values(frame.channels)
                .map((candidate) => (candidate ? posterByName.get(candidate.file.name) : undefined))
                .find(Boolean);
            if (url) {
                trip.previewDataUrl = url;
                break;
            }
        }
    }
}

function assignChannels(assets: readonly CloudSessionAsset[]): (Channel | null)[] {
    const known = assets.map((asset) => readChannel(asset.channel));
    if (assets.length === 1) return known;
    const used = new Set(known.filter((channel): channel is Channel => channel !== null));
    return known.map((channel) => {
        if (channel) return channel;
        const free = CHANNELS.find((candidate) => !used.has(candidate)) ?? null;
        if (free) used.add(free);
        return free;
    });
}

function readChannel(value: string | null | undefined): Channel | null {
    return CHANNELS.find((channel) => channel === value) ?? null;
}

export function cloudStreamUrl(asset: Pick<CloudSessionAsset, "id" | "hasPlayback">): string {
    return `/api/assets/${encodeURIComponent(asset.id)}/content${asset.hasPlayback ? "?playback=1" : ""}`;
}

function remoteCandidate(asset: CloudSessionAsset, channel: Channel | null, fingerprint: string): VideoCandidate {
    const startMs = Date.parse(asset.recordedAt ?? "");
    const startUtc = startMs / 1000;
    const file = createRemoteSourceFile({
        filename: asset.filename,
        url: cloudStreamUrl(asset),
        originalUrl: cloudStreamUrl({ id: asset.id }),
        byteSize: asset.byteSize,
        contentType: asset.contentType,
        lastModified: startMs,
    });
    return {
        file,
        relativePath: asset.filename,
        sourceKey: fingerprint,
        fingerprint,
        appliedExtractors: [],
        classifierMatches: { time: null, channel: null, mode: null, sequence: null },
        channel,
        channelConfident: channel !== null,
        sequence: null,
        recordingMode: null,
        isTimelapse: false,
        startUtc,
        durationSec: asset.durationSec ?? 0,
        wallDurationSec: null,
        driftLeadSec: null,
        startSource: "embedded",
        // recordedAt is the camera's wall clock stored as UTC; zone 0 shows it unchanged.
        cameraTzSec: 0,
        localClockOffsetHintSec: null,
        createdUtc: null,
        records: [],
        codec: null,
        codecParam: null,
        videoCodecString: null,
        rotation: 0,
        width: asset.width ?? null,
        height: asset.height ?? null,
        fps: null,
        audio: null,
        canPlay: true,
        needsHevcRemux: false,
        isTransportStream: false,
        isMatroska: false,
        audioNeedsTranscode: false,
        embeddedStartUtcHint: startUtc,
        metadataReady: true,
    };
}
