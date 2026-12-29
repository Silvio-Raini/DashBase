import { describe, expect, it } from "vitest";
import type { Trip } from "../trips.js";
import { applyCloudEvents } from "./cloud-events.js";

function trip(durationSec: number): Trip {
    return { startUtc: 1_000, durationSec, events: [] } as unknown as Trip;
}

describe("applyCloudEvents", () => {
    it("places clip-relative events on the presented cut", () => {
        const opened = trip(1);
        applyCloudEvents({ events: [{ offsetSec: 0.4, kind: "brake", severity: 1 }] }, opened);
        expect(opened.events.map((event) => event.relSec)).toEqual([0.4]);
    });

    it("shifts clip-relative events onto the original timeline", () => {
        const opened = trip(3);
        applyCloudEvents({ events: [{ offsetSec: 0.4, kind: "brake", severity: 1 }] }, opened, 1);
        expect(opened.events.map((event) => event.relSec)).toEqual([1.4]);
    });
});
