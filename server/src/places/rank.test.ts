import { describe, expect, it } from "vitest";
import { ownerRegion } from "../plates/details.js";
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

function germanPlate(assetId: string, number: string): PlateReadingRow {
    return reading({ id: `${assetId}:${number}`, assetId, number, city: null, ...ownerRegion(number, "DE") });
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
    const rank = (readings: PlateReadingRow[], assets: AssetRow[] = []) => rankPlatePlaces({ assets, readings });

    it("ranks cities and countries by how many recordings show their plates and omits plate numbers", () => {
        const ranking = rank([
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
            { code: "DE", count: 2 },
            { code: "AT", count: 1 },
        ]);
        expect(JSON.stringify(ranking)).not.toMatch(/B AB 1234|M XY 987|W 123 AB/);
    });

    it("counts each city and country once per recording", () => {
        const assets = [asset({ id: "a1", filename: "2026_0601_120000_F.MP4", channel: "front" })];
        const ranking = rank(
            ["NI AB 101", "NI AB 102", "NI AB 103", "H CD 201", "H CD 202", "H CD 203", "H CD 204"].map((number) =>
                germanPlate("a1", number),
            ),
            assets,
        );
        expect(ranking.cities.map((row) => [row.nameDe, row.count])).toEqual([
            ["Landkreis Nienburg/Weser", 1],
            ["Region Hannover", 1],
        ]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 1 }]);
    });

    it("counts the same plate again in another recording", () => {
        const assets = [
            asset({ id: "a1", filename: "2026_0601_120000_F.MP4", channel: "front" }),
            asset({
                id: "a2",
                filename: "2026_0601_130000_F.MP4",
                channel: "front",
                recordedAt: "2026-06-01T13:00:00.000Z",
            }),
        ];
        const ranking = rank([germanPlate("a1", "NI AB 101"), germanPlate("a2", "NI AB 101")], assets);
        expect(ranking.cities.map((row) => [row.nameDe, row.count])).toEqual([["Landkreis Nienburg/Weser", 2]]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 2 }]);
    });

    it("treats the cameras of one capture as one recording", () => {
        const assets = [
            asset({ id: "front", filename: "2026_0601_120000_F.MP4", channel: "front" }),
            asset({ id: "rear", filename: "2026_0601_120000_R.MP4", channel: "rear" }),
            asset({ id: "inside", filename: "2026_0601_120000_I.MP4", channel: "interior" }),
        ];
        const ranking = rank(
            [
                germanPlate("front", "NI AB 101"),
                germanPlate("rear", "NI AB 101"),
                germanPlate("rear", "NI AB 102"),
                germanPlate("inside", "H CD 201"),
            ],
            assets,
        );
        expect(ranking.cities.map((row) => [row.nameDe, row.count])).toEqual([
            ["Landkreis Nienburg/Weser", 1],
            ["Region Hannover", 1],
        ]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 1 }]);
    });

    it("treats the clips of one approval as one recording", () => {
        const assets = [
            asset({ id: "front", filename: "front.mp4", kind: "export", channel: "front", batchId: "approval" }),
            asset({ id: "rear", filename: "rear.mp4", kind: "export", channel: "rear", batchId: "approval" }),
        ];
        const ranking = rank([germanPlate("front", "NI AB 101"), germanPlate("rear", "NI AB 102")], assets);
        expect(ranking.cities.map((row) => row.count)).toEqual([1]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 1 }]);
    });

    it("keeps cities of the same name in different countries apart", () => {
        const ranking = rank([
            reading({ id: "1", number: "B AB 1234", city: "Springfield" }),
            reading({ id: "2", number: "W 123 AB", country: "AT", city: "Springfield" }),
        ]);
        expect(ranking.cities.map((row) => [row.country, row.count])).toEqual([
            ["AT", 1],
            ["DE", 1],
        ]);
    });

    it("ranks by the dataset region in both languages when a plate has one", () => {
        const region = {
            regionCode: "K",
            regionName: "Stadt Köln",
            parentRegion: "Nordrhein-Westfalen",
            isActiveCode: true,
        };
        const ranking = rank([
            reading({ id: "1", number: "K AB 1234", city: "Köln", ...region }),
            reading({ id: "2", number: "K CD 555", city: null, assetId: "a2", ...region }),
        ]);
        expect(ranking.cities).toEqual([{ name: "City of Cologne", nameDe: "Stadt Köln", country: "DE", count: 2 }]);
    });

    it("counts one plate once even when it appears in several readings of a recording", () => {
        const ranking = rank([
            reading({ id: "1", number: "B AB 1234" }),
            reading({ id: "2", number: "B AB 1234", startSec: 4, endSec: 5 }),
        ]);
        expect(ranking.cities).toEqual([{ name: "Berlin", nameDe: "Berlin", country: "DE", count: 1 }]);
        expect(ranking.countries).toEqual([{ code: "DE", count: 1 }]);
    });
});
