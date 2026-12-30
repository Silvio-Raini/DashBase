import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDuration } from "./asset-display.js";
import { ct, formatDashboardDuration, formatDistanceKm, formatGigabytes } from "./copy.js";

function stubCloudLang(lang: "de" | "en"): void {
    vi.stubGlobal("document", { documentElement: { lang } });
    vi.stubGlobal("localStorage", { getItem: () => null });
    vi.stubGlobal("navigator", { language: lang });
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("formatGigabytes", () => {
    it("always uses gigabytes with 1024³ and stays in GB for small libraries", () => {
        stubCloudLang("en");
        expect(formatGigabytes(0)).toBe("0 GB");
        expect(formatGigabytes(1024 ** 3)).toBe("1 GB");
        expect(formatGigabytes(12.4 * 1024 ** 3)).toBe("12.4 GB");
        expect(formatGigabytes(0.003 * 1024 ** 3)).toBe("0.003 GB");
        expect(formatGigabytes(2.8 * 1024 ** 2)).toMatch(/ GB$/);
        expect(formatGigabytes(2.8 * 1024 ** 2)).not.toMatch(/MB|KB|TB/);
    });

    it("localizes the decimal separator for German", () => {
        stubCloudLang("de");
        expect(formatGigabytes(12.4 * 1024 ** 3)).toBe("12,4 GB");
        expect(formatGigabytes(0.003 * 1024 ** 3)).toBe("0,003 GB");
    });

    it("shows a dash for a missing or negative size", () => {
        stubCloudLang("en");
        expect(formatGigabytes(Number.NaN)).toBe("–");
        expect(formatGigabytes(-1)).toBe("–");
    });
});

describe("formatDashboardDuration", () => {
    it("uses the cloud duration clock and a dash when length is missing", () => {
        expect(formatDashboardDuration(65)).toBe(formatDuration(65));
        expect(formatDashboardDuration(3723)).toBe("1:02:03");
        expect(formatDashboardDuration(0)).toBe("0:00");
        expect(formatDashboardDuration(null)).toBe("–");
        expect(formatDashboardDuration(undefined)).toBe("–");
        expect(formatDashboardDuration(Number.NaN)).toBe("–");
    });
});

describe("formatDistanceKm", () => {
    it("shows kilometres with one decimal and a dash without GPS distance", () => {
        stubCloudLang("en");
        expect(formatDistanceKm(12_400)).toBe("12.4 km");
        expect(formatDistanceKm(0)).toBe("0.0 km");
        expect(formatDistanceKm(null)).toBe("–");
        expect(formatDistanceKm(undefined)).toBe("–");
        stubCloudLang("de");
        expect(formatDistanceKm(12_400)).toBe("12,4 km");
    });
});

describe("dashboard copy", () => {
    it("ships the new tile labels in English and German", () => {
        stubCloudLang("en");
        expect(ct("uploadedVideos")).toBe("Uploaded videos");
        expect(ct("averageLength")).toBe("Average length");
        expect(ct("storageUsed")).toBe("Storage used");
        expect(ct("totalRecordingTime")).toBe("Total duration");
        expect(ct("approvedVideos")).toBe("Approved videos");
        expect(ct("withGps")).toBe("With GPS");
        expect(ct("distanceDriven")).toBe("Distance");
        expect(ct("inProcessing")).toBe("Processing");
        expect(ct("failedRecordings")).toBe("Failed");
        expect(ct("routePlaces")).toBe("From the driven route");
        expect(ct("platePlaces")).toBe("From recognized plates");
        expect(ct("placeCities")).toBe("Cities");
        expect(ct("placeCountries")).toBe("Countries");
        stubCloudLang("de");
        expect(ct("uploadedVideos")).toBe("Hochgeladene Videos");
        expect(ct("averageLength")).toBe("Durchschnittliche Länge");
        expect(ct("storageUsed")).toBe("Belegter Speicher");
        expect(ct("totalRecordingTime")).toBe("Gesamte Aufnahmezeit");
        expect(ct("approvedVideos")).toBe("Freigegebene Videos");
        expect(ct("withGps")).toBe("Mit GPS");
        expect(ct("distanceDriven")).toBe("Gefahrene Strecke");
        expect(ct("inProcessing")).toBe("In Verarbeitung");
        expect(ct("failedRecordings")).toBe("Fehlgeschlagen");
        expect(ct("routePlaces")).toBe("Aus der gefahrenen Route");
        expect(ct("platePlaces")).toBe("Aus erkannten Kennzeichen");
        expect(ct("placeCities")).toBe("Städte");
        expect(ct("placeCountries")).toBe("Länder");
    });
});

describe("upload copy", () => {
    it("tells the user a repeated video is already in the library", () => {
        stubCloudLang("en");
        expect(ct("uploadDuplicate")).toBe("This video is already in your library.");
        stubCloudLang("de");
        expect(ct("uploadDuplicate")).toBe("Dieses Video ist schon in deiner Mediathek.");
    });
});
