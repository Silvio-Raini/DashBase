// Camera grouping for stored cloud recordings. The server bundles this module
// (scripts/build-server-gps.mjs), so captures follow the editor's filename
// classifiers and frame grouping.

import { cameraFingerprint } from "../parsers/camera-fingerprint.js";
import { classifyFilenameChannel, classifyFilenameMode, classifyFilenameTime } from "../parsers/filename/index.js";
import type { Channel, VendorFile } from "../parsers/types.js";
import {
    candidateGroupingKey,
    estimateProvisionalDurationByFingerprint,
    frameChannels,
    groupFrames,
    type VideoCandidate,
} from "../trips.js";
import {
    buildProvisionalCandidate,
    type FilenameClassifierFields,
    filenameClassifierFields,
} from "../ui/ingest-candidate.js";

export interface StoredRecording {
    id: string;
    filename: string;
    /** Recordings of different owners never share a capture. */
    owner: string;
    /** Clock for names the classifiers cannot date. */
    fallbackStartMs: number | null;
    /** Channel for names the classifiers cannot place. */
    fallbackChannel: string | null;
    /** Null while the file has not been probed. */
    durationSec: number | null;
}

export interface CaptureMember {
    id: string;
    channel: Channel;
}

export interface FilenameFacts {
    startMs: number | null;
    channel: Channel | null;
    /** True when the filename names the mount, not only a guessed index letter. */
    confident: boolean;
    /** True when the filename marks a parking recording. */
    parking: boolean;
}

interface ClassifiedName {
    file: VendorFile;
    fingerprint: string;
    startMs: number | null;
    fields: FilenameClassifierFields;
}

const CHANNELS: readonly Channel[] = ["front", "rear", "interior", "side"];
const DEFAULT_DURATION_SEC = 60;
const CACHE_LIMIT = 20_000;
const classified = new Map<string, ClassifiedName>();

export function filenameFacts(filename: string): FilenameFacts {
    const known = classified.get(filename);
    if (known) {
        return {
            startMs: known.startMs,
            channel: known.fields.channel,
            confident: known.fields.channelConfident,
            parking: known.fields.recordingMode === "parking",
        };
    }
    const file = vendorFile(filename);
    const match = classifyFilenameChannel(file);
    return {
        startMs: classifyFilenameTime(file)?.getTime() ?? null,
        channel: match?.channel ?? null,
        confident: match?.confident ?? false,
        parking: classifyFilenameMode(file) === "parking",
    };
}

/**
 * Captures of the given recordings, each with its cameras in priority order.
 * A recording without any clock stays on its own.
 */
export function groupCaptures(recordings: readonly StoredRecording[]): CaptureMember[][] {
    const idOf = new Map<VideoCandidate, string>();
    const candidates: VideoCandidate[] = [];
    const undated: CaptureMember[][] = [];
    const unprobed: VideoCandidate[] = [];
    for (const recording of recordings) {
        const name = classify(recording.filename);
        const channel = name.fields.channel ?? CHANNELS.find((known) => known === recording.fallbackChannel) ?? null;
        const startMs = name.startMs ?? recording.fallbackStartMs;
        if (startMs === null || !Number.isFinite(startMs)) {
            undated.push([{ id: recording.id, channel: channel ?? "front" }]);
            continue;
        }
        const candidate = buildProvisionalCandidate({
            file: { ...name.file, sourceKey: recording.owner },
            fingerprint: name.fingerprint,
            startUtc: startMs / 1000,
            startSource: "name",
            cameraTzSec: 0,
            durationSec: recording.durationSec ?? DEFAULT_DURATION_SEC,
            records: [],
            appliedExtractors: [],
            classifierFields: { ...name.fields, channel },
        });
        if (recording.durationSec === null || recording.durationSec <= 0) unprobed.push(candidate);
        idOf.set(candidate, recording.id);
        candidates.push(candidate);
    }
    if (unprobed.length > 0) {
        const estimates = estimateProvisionalDurationByFingerprint(
            candidates.map((candidate) => ({
                fingerprint: candidateGroupingKey(candidate),
                startUtc: candidate.startUtc,
                channel: candidate.channel,
                sequence: candidate.sequence,
            })),
        );
        for (const candidate of unprobed) {
            candidate.durationSec = estimates.get(candidateGroupingKey(candidate)) ?? DEFAULT_DURATION_SEC;
        }
    }
    const captures = groupFrames(candidates).map((frame) =>
        frameChannels(frame).map((channel) => ({ id: idOf.get(frame.channels[channel]!)!, channel })),
    );
    return [...captures, ...undated];
}

function classify(filename: string): ClassifiedName {
    const known = classified.get(filename);
    if (known) return known;
    const file = vendorFile(filename);
    const name: ClassifiedName = {
        file,
        fingerprint: cameraFingerprint(file),
        startMs: classifyFilenameTime(file)?.getTime() ?? null,
        fields: filenameClassifierFields(file),
    };
    if (classified.size >= CACHE_LIMIT) classified.clear();
    classified.set(filename, name);
    return name;
}

/** The classifiers read only the name; uploads keep no folder path. */
function vendorFile(filename: string): VendorFile {
    return { file: new File([], filename), relativePath: filename };
}
