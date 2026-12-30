import { describe, expect, it } from "vitest";
import { groupPlateVehicles, otherRecordingIds, plateOrigin, type VehicleReading } from "./plate-vehicles.js";

function sighting(id: string, assetId = "front", overrides: Partial<VehicleReading> = {}) {
    const reading: VehicleReading = {
        id,
        number: "B AB 1234",
        country: "DE",
        city: null,
        confidence: 0.8,
        corrected: false,
        ...overrides,
    };
    return { assetId, reading };
}

describe("groupPlateVehicles", () => {
    it("joins sightings of one plate across recordings in order of appearance", () => {
        const vehicles = groupPlateVehicles([
            sighting("a"),
            sighting("b", "front", { number: "M XY 987" }),
            sighting("c", "rear", { number: "B-AB1234", confidence: 0.95 }),
            sighting("d", "front", { country: "AT" }),
        ]);
        expect(vehicles.map((vehicle) => vehicle.sightings.map(({ reading }) => reading.id))).toEqual([
            ["a", "c"],
            ["b"],
            ["d"],
        ]);
        expect(vehicles[0]!.lead.reading.id).toBe("c");
        expect(otherRecordingIds(vehicles[0]!)).toEqual(["a"]);
        expect(otherRecordingIds(vehicles[1]!)).toEqual([]);
    });

    it("shows the corrected sighting and keeps the first on a tie", () => {
        const [tied] = groupPlateVehicles([sighting("a"), sighting("b")]);
        expect(tied!.lead.reading.id).toBe("a");
        const [fixed] = groupPlateVehicles([
            sighting("a", "front", { confidence: 1 }),
            sighting("b", "rear", { corrected: true }),
        ]);
        expect(fixed!.lead.reading.id).toBe("b");
    });
});

describe("plateOrigin", () => {
    it("names region and parent region once", () => {
        expect(plateOrigin("Landkreis Nienburg/Weser", "Niedersachsen", "Deutschland")).toBe(
            "Landkreis Nienburg/Weser · Niedersachsen",
        );
        expect(plateOrigin("Berlin", "Berlin", "Deutschland")).toBe("Berlin");
        expect(plateOrigin("Paraná", "Brasilien", "Brasilien")).toBe("Paraná");
        expect(plateOrigin("Gibraltar", "Gibraltar", "Gibraltar")).toBe("");
        expect(plateOrigin(null, null, "Deutschland")).toBe("");
    });
});
