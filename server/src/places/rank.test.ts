import { describe, expect, it } from "vitest";
import type { PlateReadingRow } from "../plates/types.js";
import type { AssetRow, GpsPoint } from "../store/types.js";
import { rankPlatePlaces, rankRoutePlaces } from "./rank.js";

function asset(partial: Partial<AssetRow> & Pick<AssetRow, "id" | "filename">): AssetRow {
    return {
        userId: "u1",
        folderId: null,
        tripId: null,
        kind: "original",
        contentType: "video/mp4",
        byteSize: 8,
        storageKey: partial.filename,
        sha256: null,
        status: "ready",
        error: null,
        durationSec: 12,
        width: null,
        height: null,
        recordedAt: "2026-06-01T12:00:00.000Z",
        cameraLabel: null,
        channel: null,
        hasGps: true,
        distanceM: 1000,
        maxSpeedMps: null,
        posterStorageKey: null,
        playbackStorageKey: null,
        playbackByteSize: null,
        reviewStatus: "approved",
        description: "",
        overlay: {},
        parentAssetId: null,
        batchId: "batch-1",
        visibility: "private",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
        ...partial,
    };
}

function reading(partial: Partial<PlateReadingRow> & Pick<PlateReadingRow, "id" | "number">): PlateReadingRow {
    return {
        userId: "u1",
        assetId: "a1",
        country: "DE",
        city: "Berlin",
        confidence: 0.9,
        startSec: 0,
        endSec: 1,
        boxX: 1,
        boxY: 1,
        boxW: 10,
        boxH: 10,
        autoNumber: partial.number,
        autoCountry: "DE",
        autoCity: "Berlin",
        autoConfidence: 0.9,
        corrected: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...partial,
    };
}

function point(lat: number, lon: number, t: number): GpsPoint {
    return { lat, lon, t };
}

describe("rankRoutePlaces", () => {
    it("ranks cities and countries by how many recordings visited them", () => {
        const ranking = rankRoutePlaces({
            assets: [
                asset({
                    id: "berlin-1",
                    filename: "berlin-1.mp4",
                    batchId: null,
                    recordedAt: "2026-06-01T12:00:00.000Z",
                }),
                asset({
                    id: "berlin-2",
                    filename: "berlin-2.mp4",
                    batchId: null,
                    recordedAt: "2026-06-01T13:00:00.000Z",
                }),
                asset({ id: "munich", filename: "munich.mp4", batchId: null, recordedAt: "2026-06-01T14:00:00.000Z" }),
            ],
            tracks: new Map([
                ["berlin-1", [point(52.52, 13.405, 0), point(52.521, 13.406, 1)]],
                ["berlin-2", [point(52.52, 13.4, 0)]],
                ["munich", [point(48.137, 11.575, 0)]],
            ]),
        });
        expect(ranking.cities.map((row) => [row.name, row.count])).toEqual([
            ["Berlin", 2],
            ["Munich", 1],
        ]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 3 }]);
    });

    it("counts a multi-camera capture once and ignores pending recordings", () => {
        const ranking = rankRoutePlaces({
            assets: [
                asset({
                    id: "front",
                    filename: "2026_0601_120000_F.MP4",
                    channel: "front",
                }),
                asset({
                    id: "rear",
                    filename: "2026_0601_120000_R.MP4",
                    channel: "rear",
                }),
                asset({
                    id: "pending",
                    filename: "pending.mp4",
                    reviewStatus: "pending",
                }),
            ],
            tracks: new Map([
                ["front", [point(52.52, 13.405, 0)]],
                ["rear", [point(48.137, 11.575, 0)]],
                ["pending", [point(48.208, 16.373, 0)]],
            ]),
        });
        expect(ranking.cities).toEqual([{ name: "Berlin", nameDe: "Berlin", country: "DE", count: 1 }]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 1 }]);
    });

    it("uses only the visible cut of a recording", () => {
        const ranking = rankRoutePlaces({
            assets: [
                asset({
                    id: "cut",
                    filename: "cut.mp4",
                    overlay: { trimStartSec: 0, trimEndSec: 1 },
                }),
            ],
            tracks: new Map([["cut", [point(52.52, 13.405, 0), point(48.137, 11.575, 8)]]]),
        });
        expect(ranking.cities.map((row) => row.name)).toEqual(["Berlin"]);
    });
});

describe("rankPlatePlaces", () => {
    it("ranks cities and countries from distinct plates and omits plate numbers", () => {
        const ranking = rankPlatePlaces([
            reading({ id: "1", number: "B AB 1234", city: "Berlin" }),
            reading({ id: "2", number: "B CD 555", city: "Berlin", assetId: "a2" }),
            reading({ id: "3", number: "M XY 987", city: "München" }),
            reading({ id: "4", number: "W 123 AB", country: "AT", city: "Wien" }),
        ]);
        expect(ranking.cities.map((row) => [row.name, row.count])).toEqual([
            ["Berlin", 2],
            ["München", 1],
            ["Wien", 1],
        ]);
        expect(ranking.countries).toEqual([
            { code: "DE", count: 3 },
            { code: "AT", count: 1 },
        ]);
        expect(JSON.stringify(ranking)).not.toMatch(/B AB 1234|M XY 987|W 123 AB/);
    });

    it("ranks by the dataset region in both languages when a plate has one", () => {
        const region = {
            regionCode: "K",
            regionName: "Stadt Köln",
            parentRegion: "Nordrhein-Westfalen",
            isActiveCode: true,
        };
        const ranking = rankPlatePlaces([
            reading({ id: "1", number: "K AB 1234", city: "Köln", ...region }),
            reading({ id: "2", number: "K CD 555", city: null, ...region }),
        ]);
        expect(ranking.cities).toEqual([{ name: "City of Cologne", nameDe: "Stadt Köln", country: "DE", count: 2 }]);
    });

    it("counts one plate once even when it appears in several readings", () => {
        const ranking = rankPlatePlaces([
            reading({ id: "1", number: "B AB 1234" }),
            reading({ id: "2", number: "B AB 1234", startSec: 4, endSec: 5 }),
        ]);
        expect(ranking.cities).toEqual([{ name: "Berlin", nameDe: "Berlin", country: "DE", count: 1 }]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 1 }]);
    });
});
