import { describe, expect, it } from "vitest";
import { cameraFingerprint } from "../parsers/camera-fingerprint.js";
import { classifyFilenameTime } from "../parsers/filename/index.js";
import { frameChannels, groupTrips } from "../trips.js";
import { buildProvisionalCandidate } from "../ui/ingest-candidate.js";
import { filenameFacts, groupCaptures, type StoredRecording } from "./capture-frames.js";
import { buildCloudSession } from "./cloud-session.js";

const NAMES = [
    "2025_0314_101500_004201F.MP4",
    "2025_0314_101500_004202R.MP4",
    "2025_0314_101500_004203I.MP4",
    "2025_0314_101800_004204F.MP4",
    "2025_0314_101801_004205R.MP4",
    "2025_0314_110000_004211PF.MP4",
    "2025_0314_110000_004212PI.MP4",
    "2025_0314_120000_000120F.MP4",
    "2025_0314_120000_090877R.MP4",
];

function stored(filename: string): StoredRecording {
    return { id: filename, filename, owner: "u1", fallbackStartMs: null, fallbackChannel: null, durationSec: 60 };
}

describe("groupCaptures", () => {
    it("matches the frames the editor builds from local files", () => {
        const local = NAMES.map((name) => {
            const file = { file: new File([], name), relativePath: name };
            return buildProvisionalCandidate({
                file,
                fingerprint: cameraFingerprint(file),
                startUtc: classifyFilenameTime(file)!.getTime() / 1000,
                startSource: "name",
                cameraTzSec: 0,
                durationSec: 60,
                records: [],
                appliedExtractors: [],
            });
        });
        const expected = groupTrips(local).flatMap((trip) =>
            trip.frames.map((frame) =>
                frameChannels(frame).map((channel) => ({ id: frame.channels[channel]!.file.name, channel })),
            ),
        );
        const captures = groupCaptures(NAMES.map(stored));
        expect(captures).toHaveLength(4);
        expect(captures).toEqual(expected);
    });

    it("opens every capture as one frame in the streamed editor", async () => {
        for (const capture of groupCaptures(NAMES.map(stored))) {
            const candidates = await buildCloudSession(
                capture.map(({ id, channel }) => ({
                    id,
                    filename: id,
                    contentType: "video/mp4",
                    byteSize: 1,
                    durationSec: 60,
                    recordedAt: new Date(filenameFacts(id).startMs!).toISOString(),
                    channel,
                })),
            );
            const frames = groupTrips(candidates).flatMap((trip) => trip.frames);
            expect(frames.map(frameChannels)).toEqual([capture.map((member) => member.channel)]);
        }
    });

    it("reads clock and camera from the name", () => {
        expect(filenameFacts("2025_0314_110000_004212PI.MP4")).toEqual({
            startMs: Date.parse("2025-03-14T11:00:00.000Z"),
            channel: "interior",
            confident: true,
            parking: true,
        });
        expect(filenameFacts("2025_0314_101500_004202R.MP4")).toEqual({
            startMs: Date.parse("2025-03-14T10:15:00.000Z"),
            channel: "rear",
            confident: true,
            parking: false,
        });
        expect(filenameFacts("2025_0314_101500_R.mp4"), "rear without a sequence number").toEqual({
            startMs: Date.parse("2025-03-14T10:15:00.000Z"),
            channel: "rear",
            confident: true,
            parking: false,
        });
        expect(filenameFacts("clip.mp4")).toEqual({ startMs: null, channel: null, confident: false, parking: false });
    });
});
