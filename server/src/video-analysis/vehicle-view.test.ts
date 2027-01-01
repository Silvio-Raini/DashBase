import { describe, expect, it } from "vitest";
import { meanView, showsFacingEnd } from "./vehicle-view.js";

const front = [0.96, 0.02, 0.02];
const rear = [0.04, 0.94, 0.02];

describe("vehicle view", () => {
    it("averages the crops", () => {
        expect(meanView([front, rear])).toMatchObject({ crops: 2, front: 0.5, rear: 0.48 });
        expect(meanView([])).toBeNull();
    });

    it("accepts a front only when several crops agree", () => {
        const sure = meanView([front, front])!;
        expect(showsFacingEnd(sure, "front")).toBe(true);
        expect(showsFacingEnd(meanView([front])!, "front")).toBe(false);
        expect(showsFacingEnd(meanView([front, rear])!, "front")).toBe(false);
        expect(showsFacingEnd(meanView([rear, rear])!, "front")).toBe(false);
    });

    it("reads the rear as the facing end on a rear camera", () => {
        expect(showsFacingEnd(meanView([rear, rear])!, "rear")).toBe(true);
        expect(showsFacingEnd(meanView([front, front])!, "rear")).toBe(false);
    });
});
