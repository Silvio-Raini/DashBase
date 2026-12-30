import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { testAnalysis, testCandidate, testPaint } from "../transcode/analysis-test-helpers.js";
import { groupTrips } from "../trips.js";
import { setAnalysisExportSource } from "../video-analysis/export-source.js";
import type { VideoAnalysis } from "../video-analysis/types.js";
import {
    _resetForTests,
    analysisTimelineOf,
    captureAnalysisBurnIn,
    initExportAnalysis,
    isAnalysisExportChosen,
    isAnalysisInExport,
    setAnalysisExportChosen,
    tripHasAnalysis,
} from "./export-analysis.js";
import { _resetForTests as resetExportState, subscribeExportState } from "./export-state.js";

const front = testCandidate("front", 1000, 60);
const rear = testCandidate("rear", 1000, 60);
const trip = groupTrips([front, rear])[0]!;

function register(entries: [File, VideoAnalysis][]): void {
    const byFile = new Map(entries);
    setAnalysisExportSource({ analysisOf: (file) => byFile.get(file) ?? null, paint: testPaint });
}

beforeEach(() => {
    _resetForTests();
    resetExportState();
});

afterEach(() => {
    resetExportState();
    setAnalysisExportSource(null);
});

describe("export analysis option", () => {
    it("is unavailable without a source or without content", () => {
        expect(tripHasAnalysis(trip)).toBe(false);
        register([[front.file, { ...testAnalysis(10), frames: [] }]]);
        expect(tripHasAnalysis(trip)).toBe(false);
        register([[front.file, testAnalysis(10)]]);
        expect(tripHasAnalysis(trip)).toBe(true);
    });

    it("starts off and applies only to cameras with analysis", () => {
        register([[front.file, testAnalysis(10)]]);
        expect(isAnalysisExportChosen(trip)).toBe(false);
        expect(captureAnalysisBurnIn(trip, ["front"], 0, 10, "latin")).toBeNull();

        setAnalysisExportChosen(trip, true);
        expect(isAnalysisExportChosen({ ...trip })).toBe(true);
        expect(isAnalysisInExport(trip, ["front"])).toBe(true);
        expect(isAnalysisInExport(trip, ["rear"])).toBe(false);
        expect(captureAnalysisBurnIn(trip, ["front"], 0, 10, "latin")?.segments.front).toHaveLength(1);

        setAnalysisExportChosen(trip, false);
        expect(isAnalysisInExport(trip, ["front"])).toBe(false);
    });

    it("does not carry over to another recording", () => {
        const other = testCandidate("front", 5000, 60);
        register([
            [front.file, testAnalysis(10)],
            [other.file, testAnalysis(10)],
        ]);
        setAnalysisExportChosen(trip, true);
        expect(isAnalysisExportChosen(groupTrips([other])[0]!)).toBe(false);
    });

    it("stops applying once the source is gone", () => {
        register([[front.file, testAnalysis(10)]]);
        setAnalysisExportChosen(trip, true);
        expect(analysisTimelineOf(front.file)).toBe(analysisTimelineOf(front.file));
        setAnalysisExportSource(null);
        expect(isAnalysisInExport(trip, ["front"])).toBe(false);
        expect(analysisTimelineOf(front.file)).toBeNull();
    });

    it("treats a failing source as no analysis", () => {
        setAnalysisExportSource({
            analysisOf: () => {
                throw new Error("broken");
            },
            paint: testPaint,
        });
        expect(tripHasAnalysis(trip)).toBe(false);
    });

    it("refreshes the export when a source arrives late", () => {
        initExportAnalysis();
        let calls = 0;
        subscribeExportState(() => {
            calls += 1;
        });
        register([[front.file, testAnalysis(10)]]);
        expect(calls).toBe(1);
    });
});
