import { describe, expect, it } from "vitest";
import { automaticRow, manualRow, planReread } from "./rows.js";
import { isSuppressedBy, suppressedReadings, suppressionOf } from "./suppress.js";
import type { AutomaticPlateReading, PlateBoxSample } from "./types.js";

const AT = "2026-06-01T12:00:00.000Z";

/** A sighting whose box moves right by `speed` pixels a second. */
function sighting(
    number: string,
    from: number,
    to: number,
    place: { x?: number; y?: number; w?: number; speed?: number } = {},
): AutomaticPlateReading {
    const { x = 400, y = 300, w = 160, speed = 0 } = place;
    const boxHistory: PlateBoxSample[] = [];
    const steps = Math.max(1, Math.round((to - from) * 2));
    for (let i = 0; i <= steps; i += 1) {
        const t = from + ((to - from) * i) / steps;
        boxHistory.push({ t, x: x + speed * t, y, w, h: w / 3 });
    }
    const first = boxHistory[0]!;
    return {
        number,
        country: null,
        city: null,
        confidence: 0.6,
        startSec: from,
        endSec: to,
        boxX: first.x,
        boxY: first.y,
        boxW: first.w,
        boxH: first.h,
        rawPlate: number,
        boxHistory,
    };
}

const single = (...args: Parameters<typeof sighting>): AutomaticPlateReading => ({
    ...sighting(...args),
    boxHistory: [],
    rawPlate: null,
});

const gone = (reading: AutomaticPlateReading) => suppressionOf(automaticRow("u", "a", reading, AT), AT);

describe("plate suppression", () => {
    const sign = gone(sighting("TEMPTIN", 10, 14, { speed: 60 }));

    it("drops another reading of the same object", () => {
        expect(isSuppressedBy(sign, sighting("QX 4711", 10, 14, { speed: 60 }))).toBe(true);
    });

    it("drops a longer, shorter or shifted sighting of the same object", () => {
        expect(isSuppressedBy(sign, sighting("QX 4711", 6, 20, { speed: 60 })), "longer").toBe(true);
        expect(isSuppressedBy(sign, sighting("QX 4711", 11.5, 12, { speed: 60 })), "shorter").toBe(true);
        expect(isSuppressedBy(sign, sighting("QX 4711", 10, 14, { speed: 60, x: 430, y: 310 })), "shifted").toBe(true);
        expect(isSuppressedBy(sign, sighting("QX 4711", 10, 14, { speed: 60, x: 440, w: 80 })), "part").toBe(true);
    });

    it("drops a sighting that continues right after the deleted one", () => {
        expect(isSuppressedBy(sign, sighting("QX 4711", 14.6, 16, { speed: 60 }))).toBe(true);
        expect(isSuppressedBy(sign, sighting("QX 4711", 8, 9.5, { speed: 60 }))).toBe(true);
    });

    it("drops a similar reading a few seconds away at the same place", () => {
        const still = gone(sighting("TEMPTIN", 10, 12));
        expect(isSuppressedBy(still, sighting("TEMPL1N", 15, 16))).toBe(true);
        expect(isSuppressedBy(still, sighting("QX 4711", 15, 16))).toBe(false);
    });

    it("keeps other plates beside, before and after the deleted one", () => {
        expect(isSuppressedBy(sign, sighting("QX 4711", 10, 14, { speed: 60, x: 700 })), "beside").toBe(false);
        expect(isSuppressedBy(sign, sighting("QX 4711", 10, 14, { speed: 60, y: 420 })), "below").toBe(false);
        expect(isSuppressedBy(sign, sighting("QX 4711", 30, 34)), "later").toBe(false);
        expect(isSuppressedBy(sign, sighting("QX 4711", 2, 6)), "earlier").toBe(false);
    });

    it("keeps a plate that only crosses the deleted one's path", () => {
        const still = gone(sighting("TEMPTIN", 10, 20));
        expect(isSuppressedBy(still, sighting("QX 4711", 10, 20, { x: -2600, speed: 200 }))).toBe(false);
    });

    it("matches readings stored with a single box", () => {
        const legacy = gone(single("TEMPTIN", 10, 14));
        expect(isSuppressedBy(legacy, sighting("QX 4711", 9, 15, { x: -200, speed: 50 }))).toBe(true);
        expect(isSuppressedBy(legacy, sighting("QX 4711", 9, 15, { x: 1200 }))).toBe(false);
    });

    it("drops the same text and the same vehicle elsewhere in the recording", () => {
        expect(isSuppressedBy(sign, sighting("TEMP TIN", 60, 62))).toBe(true);
        const found = [
            { ...sighting("QX 4711", 10, 14, { speed: 60 }), trackId: "t1" },
            { ...sighting("QX 4711", 60, 62), trackId: "t1" },
            { ...sighting("B AB 1234", 10, 14, { y: 700 }), trackId: "t2" },
        ];
        expect([...suppressedReadings(found, [sign])]).toEqual(found.slice(0, 2));
    });

    it("ignores the placeholder box of a deleted plate added by hand", () => {
        const plain = single("B AB 1234", 10, 13);
        const added = gone(plain);
        const byHand = suppressionOf(manualRow("u", "a", plain, AT), AT);
        expect(added.hasLocation).toBe(true);
        expect(byHand.hasLocation).toBe(false);
        expect(isSuppressedBy(byHand, sighting("QX 4711", 10, 13))).toBe(false);
        expect(isSuppressedBy(byHand, sighting("BAB1234", 40, 42))).toBe(true);
    });

    it("lets a plate the owner added again take its re-read", () => {
        const plain = single("TEMPTIN", 10, 13, { speed: 60 });
        const again = manualRow("u", "a", plain, AT);
        const plan = planReread("u", "a", [again], [sighting("TEMPTIN", 10, 14, { speed: 60 })], AT, [sign]);
        expect(plan.inserted).toEqual([]);
        expect(plan.updated).toMatchObject([{ id: again.id, autoNumber: "TEMPTIN", endSec: 14 }]);
    });

    it("adds no automatic reading that a correction did not take", () => {
        const again = manualRow("u", "a", single("TEMPTIN", 50, 53), AT);
        const plan = planReread("u", "a", [again], [sighting("TEMPTIN", 10, 14, { speed: 60 })], AT, [sign]);
        expect(plan.inserted).toEqual([]);
    });
});
