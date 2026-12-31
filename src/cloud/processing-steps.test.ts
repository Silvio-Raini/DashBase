import { afterEach, describe, expect, it, vi } from "vitest";
import {
    failedPartsLabel,
    listedSteps,
    type ProcessingAsset,
    processingProgress,
    stateLabel,
} from "./processing-steps.js";

type Step = ProcessingAsset["steps"][number];
type State = Step["state"];

function stubCloudLang(lang: "de" | "en"): void {
    vi.stubGlobal("document", { documentElement: { lang } });
}

afterEach(() => {
    vi.unstubAllGlobals();
});

function step(name: Step["step"], state: State, durationMs: number | null = null): Step {
    return { step: name, state, durationMs };
}

function analysis(plates: State, distance: State, traffic: State) {
    return listedSteps([step("plates", plates), step("distance", distance), step("analysis", traffic)])[0]!;
}

describe("listedSteps", () => {
    it("lists plates, distance and analysis as one video analysis row after the other steps", () => {
        const rows = listedSteps([
            step("probe", "done", 100),
            step("gps", "skipped"),
            step("plates", "done", 200),
            step("distance", "done", 300),
            step("analysis", "done", 400),
        ]);
        expect(rows.map(({ step, state, durationMs }) => [step, state, durationMs])).toEqual([
            ["probe", "done", 100],
            ["gps", "skipped", null],
            ["analysis", "done", 900],
        ]);
    });

    it("shows the video analysis row for a recording that only has the plates step", () => {
        expect(listedSteps([step("plates", "done", 250)])).toMatchObject([
            { step: "analysis", state: "done", durationMs: 250 },
        ]);
    });

    it("adds no video analysis row without any of its parts", () => {
        expect(listedSteps([step("probe", "running")]).map((row) => row.step)).toEqual(["probe"]);
    });

    it.each<[State, State, State, State]>([
        ["waiting", "waiting", "waiting", "waiting"],
        ["waiting", "skipped", "skipped", "waiting"],
        ["running", "waiting", "waiting", "running"],
        ["done", "waiting", "waiting", "running"],
        ["failed", "waiting", "waiting", "running"],
        ["retrying", "running", "waiting", "running"],
        ["retrying", "waiting", "waiting", "retrying"],
        ["done", "retrying", "done", "retrying"],
        ["done", "done", "done", "done"],
        ["done", "skipped", "skipped", "done"],
        ["skipped", "skipped", "skipped", "skipped"],
        ["failed", "done", "running", "running"],
        ["failed", "done", "done", "failed"],
        ["failed", "skipped", "skipped", "failed"],
    ])("combines %s, %s and %s into %s", (plates, distance, traffic, expected) => {
        expect(analysis(plates, distance, traffic).state).toBe(expected);
    });

    it("leaves skipped parts out of the duration", () => {
        const rows = listedSteps([
            step("plates", "done", 0),
            step("distance", "skipped"),
            step("analysis", "done", 70),
        ]);
        expect(rows[0]!.durationMs).toBe(70);
    });

    it("shows no duration when a finished part has none or the row is not done", () => {
        const unknown = listedSteps([step("plates", "done"), step("analysis", "done", 70)]);
        const open = listedSteps([step("plates", "done", 50), step("analysis", "running")]);
        const failed = listedSteps([step("plates", "done", 50), step("analysis", "failed")]);
        expect(unknown[0]!.durationMs, "unknown part").toBeNull();
        expect(open[0]!.durationMs, "open row").toBeNull();
        expect(failed[0]!.durationMs, "failed row").toBeNull();
    });
});

describe("labels of the video analysis row", () => {
    it("names the failed parts of a partly failed row", () => {
        const row = analysis("failed", "done", "failed");
        stubCloudLang("en");
        expect(stateLabel(row)).toBe("Partly failed");
        expect(failedPartsLabel(row)).toBe("Failed: Plates, Traffic and lanes");
        stubCloudLang("de");
        expect(stateLabel(row)).toBe("Teilweise fehlgeschlagen");
        expect(failedPartsLabel(row)).toBe("Fehlgeschlagen: Kennzeichen, Verkehr und Fahrspuren");
    });

    it("names a failed part while the others still run", () => {
        stubCloudLang("en");
        const row = analysis("done", "failed", "running");
        expect(stateLabel(row)).toBe("In progress…");
        expect(failedPartsLabel(row)).toBe("Failed: Distance ahead");
    });

    it("reports a plain failure when every part that applied failed", () => {
        stubCloudLang("en");
        for (const row of [analysis("failed", "failed", "failed"), analysis("failed", "skipped", "skipped")]) {
            expect(stateLabel(row)).toBe("Failed");
            expect(failedPartsLabel(row)).toBeNull();
        }
    });
});

describe("processingProgress", () => {
    it("advances with each finished part of the video analysis", () => {
        const asset: ProcessingAsset = {
            id: "a",
            filename: "a.mp4",
            byteSize: 1,
            status: "processing",
            channel: null,
            group: "a",
            waitingFor: null,
            steps: [
                step("probe", "done"),
                step("plates", "done"),
                step("distance", "running"),
                step("analysis", "waiting"),
            ],
        };
        expect(processingProgress(asset)).toBe(0.5);
    });
});
