import { describe, expect, it } from "vitest";
import { pairAxes, parseAxes, parseFix, parseSpeed } from "./parse.js";
import type { TextLine } from "./recognize.js";

function line(text: string, confidence = 0.99): TextLine {
    return { text, confidence: Array.from({ length: text.length }, () => confidence) };
}

describe("parseFix", () => {
    it.each([
        ["045KM/H N:48.1000 E:11.5000", 48.1, 11.5],
        ["N48.123456 E11.654321", 48.123456, 11.654321],
        ["E11.50000,N48.10000 55km/h", 48.1, 11.5],
        ["N48.1000E11.5000", 48.1, 11.5],
        ["33.9000S 70.6000W", -33.9, -70.6],
        ["48.10000° N, 11.50000° E", 48.1, 11.5],
        ["S:33.9000 W:070.6000", -33.9, -70.6],
        ["N48°06.000' E11°30.000'", 48.1, 11.5],
        [`48°06'00.0"N 11°30'00.0"E`, 48.1, 11.5],
        ["Lat: 48.10000 Lon: -11.50000", 48.1, -11.5],
        ["Latitude: 48.1000 N Longitude: 11.5000 E", 48.1, 11.5],
        ["GARMIN 01/15/2026 10:20:00 48.10000 -11.50000 35 MPH", 48.1, -11.5],
        ["CAM X1 2026/01/15 10:20:00 N:48.1000 E:11.5000", 48.1, 11.5],
    ])("reads %s", (text, lat, lon) => {
        const fix = parseFix(line(text));
        expect(fix?.lat).toBeCloseTo(lat, 6);
        expect(fix?.lon).toBeCloseTo(lon, 6);
    });

    it.each([
        "2026-01-15 10:20:00 60KM/H",
        "CAM A229 Pro 4K",
        "48.10000 11.50000",
        "N:0.0000 E:0.0000",
        "N:--.---- E:--.----",
        "N:48.1000",
        "N:48.1000 N:11.5000",
        "N:98.1000 E:11.5000",
        "N:48.1000 E:191.5000",
        "N:48.10 E:11.50",
        "N:48.1O00 E:11.5000",
        "N:48.1000 E:11.500",
        "N:48.1000 E:11.500 12",
        "N48°66.000' E11°30.000'",
        "Lat: 48.1000 E Lon: 11.5000 N",
        "N:48.1000 E:11.5000 and N:40.1000 E:10.5000",
        "GARMIN 01/15/2026 10:20:00 48.10000 11.50000",
    ])("finds no position in %s", (text) => {
        expect(parseFix(line(text))).toBeNull();
    });

    it("rejects a position with one doubtful digit", () => {
        const doubtful = line("N:48.1000 E:11.5000");
        doubtful.confidence[6] = 0.3;
        expect(parseFix(doubtful)).toBeNull();
        expect(parseFix(line("N:48.1000 E:11.5000", 0.7))).toBeNull();
    });
});

describe("pairAxes", () => {
    it("joins latitude and longitude from separate lines in one notation", () => {
        const [lat] = parseAxes(line("48.10000 N"));
        const [lon] = parseAxes(line("11.50000 W"));
        const [other] = parseAxes(line("11.500 W"));
        expect(pairAxes(lat!, lon!)).toMatchObject({ lat: 48.1, lon: -11.5 });
        expect(pairAxes(lat!, other!)).toBeNull();
        expect(pairAxes(lat!, lat!)).toBeNull();
    });
});

describe("parseSpeed", () => {
    it("converts km/h and mph", () => {
        expect(parseSpeed(line("036KM/H N:48.1000 E:11.5000"))).toBeCloseTo(10);
        expect(parseSpeed(line("72 km/h"))).toBeCloseTo(20);
        expect(parseSpeed(line("50 MPH"))).toBeCloseTo(22.352);
    });

    it("ignores missing, ambiguous and implausible speeds", () => {
        expect(parseSpeed(line("--KM/H"))).toBeNull();
        expect(parseSpeed(line("50KM/H 60KM/H"))).toBeNull();
        expect(parseSpeed(line("900KM/H"))).toBeNull();
    });
});
