import { describe, expect, it } from "vitest";
import {
    captureStemFromFilename,
    parseChannelFromName,
    parseRecordingTimeFromName,
    recordingTimeFromFilename,
} from "./recorded-at.js";

describe("parseRecordingTimeFromName", () => {
    it("parses Viofo-style YYYY_MMDD_HHMMSS channel names", () => {
        const date = parseRecordingTimeFromName("2024_0613_124039_F.MP4");
        expect(date?.toISOString()).toBe("2024-06-13T12:40:39.000Z");
        expect(parseRecordingTimeFromName("2024_0613_124039_R.MP4")?.toISOString()).toBe("2024-06-13T12:40:39.000Z");
    });

    it("parses YYYYMMDD_HHMMSS and glued 14-digit tokens", () => {
        expect(parseRecordingTimeFromName("20240613_124039_F.mp4")?.toISOString()).toBe("2024-06-13T12:40:39.000Z");
        expect(parseRecordingTimeFromName("clip-20240613124039.mp4")?.toISOString()).toBe("2024-06-13T12:40:39.000Z");
    });

    it("returns null for unrelated names without throwing", async () => {
        expect(parseRecordingTimeFromName("random.mp4")).toBeNull();
        await expect(recordingTimeFromFilename("random.mp4")).resolves.toBeNull();
    });
});

describe("parseChannelFromName", () => {
    it("maps Viofo F/R/I letters to mounts", () => {
        expect(parseChannelFromName("2024_0613_124039_F.MP4")).toBe("front");
        expect(parseChannelFromName("2024_0613_124039_R.MP4")).toBe("rear");
        expect(parseChannelFromName("2024_0613_124039_I.MP4")).toBe("interior");
        expect(parseChannelFromName("2024_0613_124039_T.MP4")).toBe("side");
    });

    it("shares one capture stem across channel letters", () => {
        expect(captureStemFromFilename("2024_0613_124039_F.MP4")).toBe("2024_0613_124039_");
        expect(captureStemFromFilename("2024_0613_124039_R.MP4")).toBe("2024_0613_124039_");
        expect(captureStemFromFilename("random.mp4")).toBeNull();
    });
});
