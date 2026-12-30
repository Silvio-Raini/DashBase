import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { rangeSourceBitrateBps, sliceTripChannelForRange } from "../export-range.js";
import { indexOneFile } from "../parsers/internal/mp4-indexing.js";
import { createRemoteSourceFile, isRemoteSource } from "../remote-source.js";
import { testCandidate } from "../transcode/analysis-test-helpers.js";
import { groupTrips, type Trip, tripAllCandidates } from "../trips.js";
import {
    _resetForTests,
    loadRemoteSources,
    openMemoryStore,
    probeRemoteSources,
    type RemoteRange,
    RemoteSourceLoadError,
    rangeHasRemoteSources,
    remoteExportView,
    remoteOriginalSize,
} from "./export-remote-sources.js";

const fixture = (path: string) => new Uint8Array(readFileSync(resolve(process.cwd(), "tests/testdata", path)));
const H264 = fixture("no-gps-h264/clip-no-gps.mp4");
const HEVC = fixture("hevc-hev1/sample-hev1.mp4");
const ROTATED = fixture("detector-motion/face-motion-rotated.mp4");
const MKV = fixture("mkv-h264/clip-h264.mkv");

let served: Record<string, Uint8Array<ArrayBuffer>>;
let downloads: string[];
let disposed: number;
let hasRanges: boolean;

function serve(url: string, init: RequestInit): Promise<Response> {
    const bytes = served[url];
    if (!bytes) return Promise.resolve(new Response("missing", { status: 404 }));
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("range") ?? "");
    if (range && hasRanges) {
        const start = Number(range[1]);
        const end = Math.min(Number(range[2]), bytes.length - 1);
        return Promise.resolve(
            new Response(bytes.slice(start, end + 1), {
                status: 206,
                headers: { "content-range": `bytes ${start}-${end}/${bytes.length}` },
            }),
        );
    }
    if (!range) downloads.push(url);
    return Promise.resolve(new Response(bytes.slice(), { headers: { "content-length": String(bytes.length) } }));
}

beforeEach(() => {
    served = { "/a": H264, "/b": H264, "/a?copy": H264 };
    downloads = [];
    disposed = 0;
    hasRanges = true;
    _resetForTests({
        fetch: serve,
        index: (file, signal) => indexOneFile(file, false, signal),
        canDecode: async (query) => query.codec !== "hevc",
        openStore: async () => ({
            ...openMemoryStore(),
            dispose: async () => {
                disposed += 1;
            },
        }),
    });
});

function remote(url: string, opts: { name?: string; copy?: string; start?: number } = {}) {
    const file = createRemoteSourceFile({
        filename: opts.name ?? "clip.mp4",
        url: opts.copy ?? url,
        originalUrl: url,
        byteSize: served[url]?.length ?? 1000,
    });
    // Differs from the file's own length, as server metadata may.
    return testCandidate("front", opts.start ?? 1000, 2.9, file);
}

function rangeOf(trip: Trip, overrides: Partial<RemoteRange> = {}): RemoteRange {
    return { trip, channels: ["front"], startSec: 0, endSec: 2, needsDecode: true, ...overrides };
}

const signal = () => new AbortController().signal;
const load = (range: RemoteRange) => loadRemoteSources(range, signal(), () => {});
const only = (trip: Trip) => tripAllCandidates(trip)[0]!;
const probe = (range: RemoteRange) => new Promise<void>((done) => probeRemoteSources(range, done));

describe("loadRemoteSources", () => {
    it("substitutes downloaded files in a copy of the trip and keeps the slicing", async () => {
        const first = remote("/a");
        const second = remote("/b", { start: 1002.9 });
        const trip = groupTrips([first, second])[0]!;
        const loaded = await load(rangeOf(trip));
        expect(downloads).toEqual(["/a"]);
        const [a, b] = tripAllCandidates(loaded.trip);
        expect(isRemoteSource(a!.file)).toBe(false);
        expect(a!.file.size).toBe(H264.length);
        expect(a!.codec).toBe("avc");
        expect(a!.fps).toBeCloseTo(30);
        expect(a!.durationSec).toBe(2.9);
        expect(b!.file, "outside the range").toBe(second.file);
        expect(only(trip).file, "the open trip").toBe(first.file);
        const placement = (t: Trip) =>
            sliceTripChannelForRange(t, "front", 0, 2).map(({ file: _file, fps: _fps, ...rest }) => rest);
        expect(placement(loaded.trip)).toEqual(placement(trip));
        expect(disposed).toBe(0);
        await loaded.release();
        expect(disposed).toBe(1);
    });

    it("prefers the original over the streamed copy", async () => {
        const trip = groupTrips([remote("/a", { copy: "/a?copy" })])[0]!;
        const loaded = await load(rangeOf(trip));
        expect(downloads).toEqual(["/a"]);
        expect(remoteOriginalSize(loaded.trip, "front", 0, 2)).toEqual({ width: 640, height: 360 });
    });

    it("decodes the copy of an undecodable original but stream-copies the original", async () => {
        served["/a"] = HEVC;
        const trip = groupTrips([remote("/a", { copy: "/a?copy" })])[0]!;
        const decoded = await load(rangeOf(trip));
        expect(only(decoded.trip).codec).toBe("avc");
        expect(remoteOriginalSize(decoded.trip, "front", 0, 2)).toBeNull();
        const copied = await load(rangeOf(trip, { needsDecode: false }));
        expect(only(copied.trip).codec).toBe("hevc");
        expect(downloads).toEqual(["/a?copy", "/a"]);
    });

    it("reads the copy when only the server reads the container", async () => {
        served["/a"] = new Uint8Array(100);
        const trip = groupTrips([remote("/a", { copy: "/a?copy", name: "clip.avi" })])[0]!;
        const loaded = await load(rangeOf(trip, { needsDecode: false }));
        expect(downloads).toEqual(["/a?copy"]);
        expect(only(loaded.trip).file.name).toBe("clip.mp4");
    });

    it("keeps a readable original without an index up front", async () => {
        served["/a"] = MKV;
        const trip = groupTrips([remote("/a", { copy: "/a?copy", name: "clip.mkv" })])[0]!;
        const loaded = await load(rangeOf(trip));
        expect(downloads).toEqual(["/a"]);
        expect(only(loaded.trip).isMatroska).toBe(true);
    });

    it("falls back to the copy when the downloaded original is unusable", async () => {
        served["/a"] = HEVC;
        hasRanges = false;
        const trip = groupTrips([remote("/a", { copy: "/a?copy" })])[0]!;
        const loaded = await load(rangeOf(trip));
        expect(downloads).toEqual(["/a", "/a?copy"]);
        expect(only(loaded.trip).codec).toBe("avc");
    });

    it("reports progress up to the end", async () => {
        const trip = groupTrips([remote("/a")])[0]!;
        const seen: number[] = [];
        await loadRemoteSources(rangeOf(trip), signal(), (fraction) => seen.push(fraction));
        expect(seen.at(-1)).toBeCloseTo(1);
    });

    it("fails with a load error and cleans up when the download fails", async () => {
        const trip = groupTrips([remote("/a")])[0]!;
        await probe(rangeOf(trip));
        delete served["/a"];
        await expect(load(rangeOf(trip))).rejects.toBeInstanceOf(RemoteSourceLoadError);
        expect(disposed).toBe(1);
    });

    it("stops with an AbortError on cancel", async () => {
        const trip = groupTrips([remote("/a")])[0]!;
        const controller = new AbortController();
        await expect(
            loadRemoteSources(rangeOf(trip), controller.signal, () => controller.abort()),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(disposed).toBe(1);
    });
});

describe("remoteExportView", () => {
    it("knows the metadata without downloading the recording", async () => {
        const trip = groupTrips([remote("/a")])[0]!;
        expect(rangeHasRemoteSources(rangeOf(trip))).toBe(true);
        expect(remoteExportView(trip, true)).toBe(trip);
        await probe(rangeOf(trip));
        const view = remoteExportView(trip, true);
        expect(only(view).fps).toBeCloseTo(30);
        expect(only(view).file.size).toBe(0);
        expect(only(trip).fps).toBeNull();
        expect(downloads).toEqual([]);
        expect(rangeSourceBitrateBps(sliceTripChannelForRange(view, "front", 0, 2))).toBeCloseTo(
            (H264.length * 8) / 2.9,
        );
    });

    it("finds an index that lies behind a large box", async () => {
        const ftypEnd = new DataView(H264.buffer, H264.byteOffset).getUint32(0);
        const padding = new Uint8Array(200_000);
        new DataView(padding.buffer).setUint32(0, padding.length);
        padding.set(new TextEncoder().encode("free"), 4);
        served["/a"] = new Uint8Array(Buffer.concat([H264.subarray(0, ftypEnd), padding, H264.subarray(ftypEnd)]));
        const trip = groupTrips([remote("/a")])[0]!;
        await probe(rangeOf(trip));
        expect(only(remoteExportView(trip, true)).codec).toBe("avc");
    });

    it("turns the original's size upright", async () => {
        served["/a"] = ROTATED;
        const { indexed } = await indexOneFile(new File([ROTATED], "clip.mp4"), false);
        const trip = groupTrips([remote("/a", { copy: "/a?copy" })])[0]!;
        await probe(rangeOf(trip));
        expect([90, 270]).toContain(indexed!.rotation);
        expect(remoteOriginalSize(remoteExportView(trip, true), "front", 0, 2)).toEqual({
            width: indexed!.height,
            height: indexed!.width,
        });
    });

    it("leaves local trips alone", () => {
        const trip = groupTrips([testCandidate("front", 1000, 3)])[0]!;
        expect(rangeHasRemoteSources(rangeOf(trip))).toBe(false);
        expect(remoteExportView(trip, true)).toBe(trip);
    });
});
