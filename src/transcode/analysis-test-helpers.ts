// Test-only analysis data and a recording canvas for the burn-in tests.

import type { Channel } from "../parsers/types.js";
import type { VideoCandidate } from "../trips.js";
import type { AnalysisPaint } from "../video-analysis/draw.js";
import { ANALYSIS_COLOR_KEYS, type AnalysisColors, defaultAnalysisSettings } from "../video-analysis/settings.js";
import type { AnalysisBox, AnalysisFrame, VideoAnalysis } from "../video-analysis/types.js";

export function testPaint(): AnalysisPaint {
    return {
        settings: defaultAnalysisSettings(),
        colors: Object.fromEntries(ANALYSIS_COLOR_KEYS.map((key) => [key, "#ff0000"])) as AnalysisColors,
        halo: "#000000",
        labelBackground: "#000000",
        labelText: "#ffffff",
        lightColors: { red: "#ff0000", yellow: "#ffff00", green: "#00ff00" },
        signLabels: {},
        speedLabel: "{speed}",
        fontFamily: "sans-serif",
    };
}

export function testFrame(t: number, box: AnalysisBox = [100, 100, 200, 100]): AnalysisFrame {
    return {
        t,
        pedestrians: [{ id: "p1", box, confidence: 0.9 }],
        cyclists: [],
        vehicles: [],
        trafficSigns: [],
        trafficLights: [],
        lanes: [],
    };
}

/** One sample per second; the box moves right by 10 px each second. */
export function testAnalysis(seconds: number, width = 1000, height = 500): VideoAnalysis {
    return {
        videoId: "test",
        fps: 30,
        width,
        height,
        frames: Array.from({ length: seconds + 1 }, (_, t) => testFrame(t, [t * 10, 100, 100, 100])),
    };
}

export function testCandidate(channel: Channel, startUtc: number, durationSec: number, file?: File): VideoCandidate {
    const source = file ?? new File([new Uint8Array(16)], `${startUtc}-${channel}.mp4`);
    return {
        file: source,
        relativePath: source.name,
        fingerprint: "fp:cam",
        appliedExtractors: [],
        classifierMatches: { time: null, channel: null, mode: null, sequence: null },
        channel,
        channelConfident: true,
        sequence: null,
        recordingMode: null,
        isTimelapse: false,
        startUtc,
        durationSec,
        wallDurationSec: null,
        driftLeadSec: null,
        startSource: "mp4",
        cameraTzSec: null,
        createdUtc: null,
        records: [],
        codec: null,
        codecParam: null,
        videoCodecString: null,
        rotation: 0,
        width: null,
        height: null,
        fps: null,
        audio: null,
        canPlay: true,
        needsHevcRemux: false,
        isTransportStream: false,
        isMatroska: false,
        audioNeedsTranscode: false,
        embeddedStartUtcHint: null,
        localClockOffsetHintSec: null,
    };
}
