import { describe, expect, it } from "vitest";
import { lookupPlace } from "./lookup.js";

describe("lookupPlace", () => {
    it("names Berlin and Germany from a city-center coordinate", () => {
        expect(lookupPlace(52.52, 13.405)).toMatchObject({ country: "DE", city: "Berlin", cityDe: "Berlin" });
    });

    it("keeps the German city name for Munich", () => {
        expect(lookupPlace(48.137, 11.575)).toMatchObject({ country: "DE", city: "Munich", cityDe: "München" });
    });

    it("names Vienna in Austria", () => {
        expect(lookupPlace(48.208, 16.373)).toMatchObject({ country: "AT", city: "Vienna", cityDe: "Wien" });
    });

    it("returns no place for a mid-ocean coordinate", () => {
        expect(lookupPlace(0, -30)).toEqual({ country: null, city: null, cityDe: null });
    });
});
