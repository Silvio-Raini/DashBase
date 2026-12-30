import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { closeBandOcr, decodeBandText, decodeCasedText } from "./band-ocr.js";
import { findBands, locateRightBand } from "./bands.js";
import { countryFromBandCode, MODEL_COUNTRIES } from "./countries.js";
import { suppressOverlaps, tileRects } from "./geometry.js";
import type { RgbImage } from "./image.js";
import { codeAfterCountryName } from "./inscription.js";
import { assignCorrectionMatches, mergeTracks } from "./merge.js";
import { closePlateOcr, decodeOcr, type OcrResult } from "./ocr.js";
import { measureCrop } from "./quality.js";
import { type CropReading, type RecognizedTrack, readBandCode, readTrack, recognizeTrack } from "./recognize.js";
import { measurePrefixLength } from "./split.js";
import { BEST_CROPS, type PlateTrack, PlateTracker, type TrackCrop } from "./track.js";

type Color = [number, number, number];
const WHITE: Color = [240, 240, 240];
const BLUE: Color = [0, 51, 153];
const BLACK: Color = [20, 20, 20];

function canvas(width: number, height: number, color: Color = WHITE): RgbImage {
    const image = { data: new Uint8Array(width * height * 3), width, height };
    fill(image, 0, 0, width, height, color);
    return image;
}

function fill(image: RgbImage, x: number, y: number, w: number, h: number, color: Color): void {
    for (let row = y; row < y + h; row += 1) {
        for (let col = x; col < x + w; col += 1) image.data.set(color, (row * image.width + col) * 3);
    }
}

function stripes(width: number, height: number, contrast: number): RgbImage {
    const image = canvas(width, height, [128, 128, 128]);
    const dark = 128 - contrast;
    for (let x = 0; x < width; x += 8) fill(image, x, 0, Math.min(4, width - x), height, [dark, dark, dark]);
    return image;
}

function box(x: number, y = 100, w = 160, h = 40) {
    return { x, y, w, h, score: 0.8 };
}

function ocr(text: string, confidence = 0.98, country: string | null = "DE"): OcrResult {
    const countryScores = new Float32Array(MODEL_COUNTRIES.length + 1);
    countryScores[country ? MODEL_COUNTRIES.indexOf(country) : MODEL_COUNTRIES.length] = 1;
    return {
        text,
        charConfidences: [...text].map(() => confidence),
        confidence,
        countryCode: country,
        countryConfidence: 1,
        countryScores,
    };
}

function crop(t: number, x = 100, image = canvas(160, 40)): TrackCrop {
    return { t, box: box(x, 100, image.width, image.height), image, quality: measureCrop(image) };
}

function track(id: number, times: number[], x = 100): PlateTrack {
    return {
        id,
        samples: times.map((t) => ({ t, x, y: 100, w: 160, h: 40 })),
        crops: times.map((t) => crop(t, x)),
    };
}

function readings(of: PlateTrack, results: OcrResult[]): CropReading[] {
    return results.map((result, i) => ({ crop: of.crops[i]!, ocr: result, bands: { left: null, right: null } }));
}

async function recognized(id: number, times: number[], text: string, x = 100): Promise<RecognizedTrack> {
    const of = track(id, times, x);
    return (await recognizeTrack(
        of,
        readings(
            of,
            times.map(() => ocr(text)),
        ),
    ))!;
}

function fixture(name: string, width: number, height: number): RgbImage {
    const raw = execFileSync("ffmpeg", [
        "-v",
        "error",
        "-i",
        resolve(`../tests/testdata/plate-read/${name}.png`),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
    ]);
    return { data: new Uint8Array(raw), width, height };
}

function fixtureTrack(image: RgbImage): PlateTrack {
    const crops = [0, 0.5].map((t) => crop(t, 100, image));
    return {
        id: 1,
        samples: crops.map((item) => ({ t: item.t, x: 100, y: 100, w: image.width, h: image.height })),
        crops,
    };
}

describe("detection geometry", () => {
    it("scans large frames whole and in overlapping tiles", () => {
        expect(tileRects(1280, 720)).toHaveLength(1);
        const tiles = tileRects(3840, 2160);
        expect(tiles[0]).toEqual({ sx: 0, sy: 0, sw: 3840, sh: 2160 });
        expect(tiles).toHaveLength(3);
        expect(tiles[2]!.sx + tiles[2]!.sw).toBe(3840);
    });

    it("keeps the whole plate over a fragment cut by a tile edge", () => {
        const kept = suppressOverlaps(
            [{ ...box(100, 100, 80), score: 0.9 }, { ...box(100, 100, 160), score: 0.7 }, box(600)],
            0.4,
        );
        expect(kept.map((item) => item.w)).toEqual([160, 160]);
        expect(kept[0]!.score).toBeCloseTo(0.9);
    });
});

describe("measureCrop", () => {
    it("rates sharper and wider crops higher", () => {
        const sharp = measureCrop(stripes(200, 50, 120));
        expect(sharp.score).toBeGreaterThan(measureCrop(stripes(200, 50, 30)).score);
        expect(sharp.score).toBeGreaterThan(measureCrop(stripes(100, 50, 120)).score);
        expect(measureCrop(canvas(200, 50)).sharpness).toBeCloseTo(0);
    });
});

describe("PlateTracker", () => {
    const frame = stripes(1280, 720, 100);

    it("follows two moving plates on separate tracks and keeps the best crops", () => {
        const tracker = new PlateTracker();
        for (let i = 0; i < 8; i += 1) tracker.update(i / 2, frame, [box(100 + i * 60), box(1100 - i * 20, 400)]);
        const tracks = tracker.finish();
        expect(tracks.map((item) => item.id)).toEqual([1, 2]);
        expect(tracks.every((item) => item.samples.length === 8 && item.crops.length === BEST_CROPS)).toBe(true);
        expect(tracks[0]!.samples[7]!.x).toBe(520);
    });

    it("bridges a short gap and starts over after a long one", () => {
        const tracker = new PlateTracker();
        tracker.update(0, frame, [box(100)]);
        tracker.update(2, frame, [box(110)]);
        tracker.update(10, frame, [box(110)]);
        expect(tracker.finish().map((item) => item.samples.length)).toEqual([2, 1]);
    });

    it("drops tracks that never reach a readable width", () => {
        const tracker = new PlateTracker();
        tracker.update(0, frame, [box(100, 100, 40, 12)]);
        expect(tracker.finish()).toEqual([]);
    });
});

describe("decodeOcr", () => {
    it("decodes characters up to the padding and the leading country", () => {
        const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_";
        const plate = new Float32Array(370);
        [..."AB12______"].forEach((char, slot) => {
            plate[slot * 37 + alphabet.indexOf(char)] = slot === 1 ? 0.8 : 1;
        });
        const region = new Float32Array(66);
        region[MODEL_COUNTRIES.indexOf("FR")] = 0.9;
        const result = decodeOcr(plate, region)!;
        expect(result).toMatchObject({ text: "AB12", countryCode: "FR" });
        expect(result.confidence).toBeCloseTo(0.8);
    });
});

describe("findBands", () => {
    it("finds the left band", () => {
        const image = canvas(400, 100);
        fill(image, 10, 10, 36, 80, BLUE);
        expect(findBands(image)).toEqual({ left: { x: 10, y: 10, w: 36, h: 80 }, right: null });
    });

    it("finds a right band whose upper half holds a logo", () => {
        const image = canvas(400, 100);
        fill(image, 0, 0, 40, 100, BLUE);
        fill(image, 360, 0, 40, 50, [240, 190, 0]);
        fill(image, 360, 50, 40, 50, BLUE);
        expect(findBands(image).right).toEqual({ x: 360, y: 0, w: 40, h: 100 });
    });

    it("finds no band on a plain or fully blue plate", () => {
        expect(findBands(canvas(400, 100))).toEqual({ left: null, right: null });
        expect(findBands(canvas(400, 100, BLUE))).toEqual({ left: null, right: null });
        expect(findBands(canvas(400, 100, BLACK))).toEqual({ left: null, right: null });
    });
});

describe("locateRightBand", () => {
    it("gives a narrowed right band the width of the left one", () => {
        const bands = { left: { x: 10, y: 10, w: 40, h: 80 }, right: { x: 360, y: 10, w: 20, h: 80 } };
        expect(locateRightBand(canvas(400, 100), bands)).toEqual({ x: 350, y: 10, w: 40, h: 80 });
    });

    it("finds a faded right band opposite the left one", () => {
        const image = canvas(400, 100);
        fill(image, 10, 10, 40, 80, BLUE);
        expect(locateRightBand(image, findBands(image))).toBeNull();
        fill(image, 350, 10, 40, 80, [190, 200, 225]);
        const bands = findBands(image);
        expect(bands.right).toBeNull();
        expect(locateRightBand(image, bands)).toEqual({ x: 350, y: 10, w: 40, h: 80 });
    });
});

describe("codeAfterCountryName", () => {
    it("takes only the code behind the country name", () => {
        expect(codeAfterCountryName("THAILAND42")).toBe("42");
        expect(codeAfterCountryName("THA1LAND42")).toBeNull();
        expect(codeAfterCountryName("THALLAND01")).toBe("01");
        expect(codeAfterCountryName("N2222")).toBeNull();
    });
});

describe("decodeBandText", () => {
    it("collapses repeats and skips blanks", () => {
        const classes = 438;
        const steps = [0, 8, 8, 0, 6, 6];
        const data = new Float32Array(steps.length * classes);
        steps.forEach((best, step) => {
            data[step * classes + best] = 0.9;
        });
        expect(decodeBandText(data, steps.length, classes)?.text).toBe("75");
    });

    it("keeps the case only in the general reading", () => {
        const classes = 438;
        const steps = [11, 0, 38];
        const data = new Float32Array(steps.length * classes);
        steps.forEach((best, step) => {
            data[step * classes + best] = 0.5 + step / 10;
        });
        expect(decodeBandText(data, steps.length, classes)?.text).toBe("AB");
        expect(decodeBandText(data, steps.length, classes)?.confidence).toBeCloseTo(0.5);
        const cased = decodeCasedText(data, steps.length, classes)!;
        expect(cased.text).toBe("Ab");
        expect(cased.charConfidences[1]).toBeCloseTo(0.7);
    });
});

describe("measurePrefixLength", () => {
    const image = canvas(400, 100);
    // The gap behind the second character spans 30-50 % of the width.
    const reader = async (rest: RgbImage) => {
        const cut = 1 - rest.width / image.width;
        if (cut < 0.2) return "HHA1234";
        if (cut < 0.25) return "HA1234";
        if (cut < 0.3) return null;
        return cut < 0.5 ? "A1234" : "1234";
    };

    it("picks the split at the widest gap", async () => {
        expect(await measurePrefixLength(image, "HHA1234", [1, 2], reader)).toBe(2);
    });

    it("stays undecided without a clear lead", async () => {
        expect(await measurePrefixLength(image, "HHA1234", [1, 2], async () => null)).toBeNull();
    });
});

describe("recognizeTrack", () => {
    afterAll(async () => {
        await closePlateOcr();
        await closeBandOcr();
    });

    it("votes over the crops and enriches the result", async () => {
        const of = track(1, [0, 0.5, 1, 1.5]);
        const result = await recognizeTrack(
            of,
            readings(of, [ocr("NISH2004"), ocr("NISH2004"), ocr("NISH200A", 0.7), ocr("ZZ999ZZ")]),
        );
        expect(result).toMatchObject({ rawPlate: "NISH2004", plate: "NI SH 2004", countryCode: "DE" });
        expect(result!.readings).toHaveLength(3);
        expect(result!.region?.code).toBe("NI");
    });

    it("keeps the raw text beside a corrected plate", async () => {
        const of = track(1, [0]);
        const result = await recognizeTrack(of, readings(of, [ocr("W0BKT482")]));
        expect(result).toMatchObject({ rawPlate: "W0BKT482", plate: "WOB KT 482" });
    });

    it("asks more of a single crop", async () => {
        const of = track(1, [0, 0.5]);
        expect(await recognizeTrack(of, readings(of, [ocr("NISH2004", 0.8)]))).toBeNull();
        expect(await recognizeTrack(of, readings(of, [ocr("NISH2004", 0.8), ocr("NISH2004", 0.8)]))).not.toBeNull();
    });

    it("lets a weak crop confirm a sure one that reads the same", async () => {
        const of = track(1, [0, 0.5]);
        const result = await recognizeTrack(of, readings(of, [ocr("NISH2004", 0.99), ocr("NISH2004", 0.42)]));
        expect(result!.confidence).toBeCloseTo(0.99);
        const split = await recognizeTrack(of, readings(of, [ocr("NISH2004", 0.99), ocr("NISH2001", 0.42)]));
        expect(split!.confidence).toBeLessThan(0.99);
    });

    it("keeps a supported guess below the sure level", async () => {
        const of = track(1, [0, 0.5, 1]);
        const result = await recognizeTrack(
            of,
            readings(of, [ocr("NISH2004", 0.65), ocr("NISH2004", 0.65), ocr("NISH2001", 0.5)]),
        );
        expect(result).toMatchObject({ plate: "NI SH 2004", countryCode: "DE" });
        expect(result!.confidence).toBeLessThan(0.75);
    });

    it.each([
        ["too weak", [ocr("NISH2004", 0.5), ocr("NISH2004", 0.5)]],
        ["no country", [ocr("12AB345", 0.65, null), ocr("12AB345", 0.65, null)]],
        ["no layout", [ocr("12345678", 0.65, "FR"), ocr("12345678", 0.65, "FR")]],
        ["split readings", [ocr("NISH2004", 0.65), ocr("NISH2099", 0.6)]],
        ["mostly other text", [ocr("NISH2004", 0.65), ocr("NISH2004", 0.65), ocr("ZZ999ZZ", 0.5), ocr("QQ555QQ", 0.5)]],
    ])("drops an implausible guess: %s", async (_name, results) => {
        const of = track(
            1,
            results.map((_, i) => i / 2),
        );
        expect(await recognizeTrack(of, readings(of, results))).toBeNull();
    });

    it("reads the codes in both bands of a synthetic crop", async () => {
        const image = fixture("two-band-crop", 520, 110);
        const bands = findBands(image);
        expect(countryFromBandCode((await readBandCode(image, bands.left!)) ?? "")).toBe("FR");
        const of: PlateTrack = {
            id: 1,
            samples: [{ t: 0, x: 100, y: 100, w: 520, h: 110 }],
            crops: [crop(0, 100, image)],
        };
        const result = await recognizeTrack(of, await readTrack(of));
        expect(result).toMatchObject({ plate: "AB-123-CD", countryCode: "FR" });
        expect(result!.region).toMatchObject({ code: "75", position: "blue_band_right" });
    }, 30_000);

    it("drops a road sign in mixed case that the plate model misreads", async () => {
        const of = fixtureTrack(fixture("road-sign-crop", 360, 120));
        const read = await readTrack(of);
        expect(read).toHaveLength(2);
        // Lifted above the sure level, so only the sign check can drop it.
        const sure = read.map((item) => ocr(item.ocr.text, 0.95, null));
        const blank = track(2, [0, 0.5]);
        expect(await recognizeTrack(blank, readings(blank, sure))).not.toBeNull();
        expect(await recognizeTrack(of, readings(of, sure))).toBeNull();
    }, 30_000);

    it("keeps a letter-only vanity plate without a country", async () => {
        const of = fixtureTrack(fixture("vanity-crop", 480, 110));
        const result = await recognizeTrack(of, await readTrack(of));
        expect(result).toMatchObject({ plate: "ROCKET", countryCode: null });
    }, 30_000);
});

describe("mergeTracks", () => {
    it("gives one vehicle one track id and a reading per sighting", async () => {
        const merged = mergeTracks([
            await recognized(1, [0, 0.5], "NISH2004"),
            await recognized(2, [3, 3.5], "NISH2004", 300),
            await recognized(3, [60, 60.5], "NISH2004"),
            await recognized(4, [0, 0.5], "WOBKT482", 700),
        ]);
        expect(merged.map((item) => [item.trackId, item.number, item.startSec, item.endSec])).toEqual([
            ["t1", "NI SH 2004", 0, 3.5],
            ["t2", "WOB KT 482", 0, 0.5],
            ["t1", "NI SH 2004", 60, 60.5],
        ]);
        expect(merged[0]).toMatchObject({
            country: "DE",
            countryCode: "DE",
            city: "Landkreis Nienburg/Weser",
            rawPlate: "NISH2004",
            regionCode: "NI",
            regionName: "Landkreis Nienburg/Weser",
            parentRegion: "Niedersachsen",
            isActiveCode: true,
        });
        expect(merged[0]!.boxHistory!.map((sample) => sample.x)).toEqual([100, 100, 300, 300]);
    });

    it("joins a near miss seen later but not one seen at the same time", async () => {
        const lead = await recognized(1, [0, 0.5, 1], "NISH2004");
        const later = mergeTracks([lead, await recognized(2, [20], "NISH2001")]);
        expect(new Set(later.map((item) => item.number))).toEqual(new Set(["NI SH 2004"]));
        const beside = mergeTracks([lead, await recognized(2, [0.5], "NISH2001", 700)]);
        expect(new Set(beside.map((item) => item.trackId)).size).toBe(2);
    });

    it("lets a sure reading lead over a longer guess", async () => {
        const of = track(2, [20, 20.5, 21]);
        const guess = (await recognizeTrack(
            of,
            readings(
                of,
                [0, 1, 2].map(() => ocr("NISH2099", 0.65)),
            ),
        ))!;
        const merged = mergeTracks([guess, await recognized(1, [0, 0.5], "NISH2004")]);
        expect(merged.map((item) => item.number)).toEqual(["NI SH 2004", "NI SH 2004"]);
        expect(merged[1]!.confidence).toBeGreaterThan(0.75);
    });

    it("joins a near miss whose followed path overlaps the other track", async () => {
        const lead = await recognized(1, [0, 0.5], "NISH2004");
        const later = await recognized(2, [1, 1.5], "NISH2001", 200);
        const step = (t: number, x: number) => ({ t, x, y: 100, w: 160, h: 40 });
        lead.track.seen = { startSec: 0, endSec: 0.5 };
        lead.track.samples.push(step(0.7, 900));
        later.track.seen = { startSec: 1, endSec: 1.5 };
        later.track.samples.unshift(step(0.4, 500), step(0.6, 600), step(0.9, 180));
        const merged = mergeTracks([lead, later]);
        expect(merged).toHaveLength(1);
        expect(merged[0]!.boxHistory!.map((sample) => [sample.t, sample.x])).toEqual([
            [0, 100],
            [0.5, 100],
            [0.7, 900],
            [0.9, 180],
            [1, 200],
            [1.5, 200],
        ]);
    });

    it("starts the span where the plate becomes readable", async () => {
        const item = await recognized(1, [0, 0.5, 1], "NISH2004");
        item.track.samples[0]!.w = 30;
        expect(mergeTracks([item])[0]!.startSec).toBe(0.5);
    });
});

describe("assignCorrectionMatches", () => {
    it("matches a correction by where the plate was at that time", async () => {
        const [reading] = mergeTracks([
            await recognized(1, [0, 0.5, 1], "NISH2004"),
            await recognized(2, [3], "NISH2004", 900),
        ]);
        const kept = { ...reading!, id: "k", autoNumber: "XXXX", number: "YYYY", startSec: 3, endSec: 3, boxX: 900 };
        expect(assignCorrectionMatches([kept], [reading!])).toEqual([kept]);
    });

    it("matches a correction whose own number the reader now finds", async () => {
        const [reading] = mergeTracks([await recognized(1, [0], "NISH2004")]);
        const kept = { ...reading!, id: "k", autoNumber: "XXXX", number: "NI-SH 2004", boxX: 900 };
        expect(assignCorrectionMatches([kept], [reading!])).toEqual([kept]);
    });
});
