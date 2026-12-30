#!/usr/bin/env node
// Generate synthetic recordings without a GPS track whose picture carries
// burned-in coordinates in the style of dashcam overlays.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const directory = resolve(root, "tests/testdata/overlay-gps");
const font = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf";
const boldFont = "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf";
const fps = 5;
const seconds = 12;
const work = mkdtempSync(join(tmpdir(), "overlay-gps-"));
mkdirSync(directory, { recursive: true });

// Invented route: 0.0001 degrees north and east per second, about 47 km/h.
const lat = (t) => 48.1 + t * 0.0001;
const lon = (t) => 11.5 + t * 0.0001;

const scene = [
    "drawbox=x=0:y=0:w=iw:h=300:color=0x8fa8c0:t=fill",
    "drawbox=x=0:y=300:w=iw:h=60:color=0x4d6b3c:t=fill",
    "drawbox=x=0:y=360:w=iw:h=360:color=0x55585c:t=fill",
    "drawbox=x=0:y=640:w=iw:h=80:color=0x1c1d20:t=fill",
    "drawbox=x=620:y=420:w=24:h=120:color=0xd8d8d0:t=fill",
];

let texts = 0;

function text(value, t, { x, y, size = 24, face = font }) {
    texts += 1;
    const file = join(work, `${texts}.txt`);
    writeFileSync(file, value);
    return (
        `drawtext=fontfile=${face}:textfile=${file}:expansion=none:fontsize=${size}:fontcolor=white:` +
        `borderw=2:bordercolor=black:x=${x}:y=${y}:enable='between(t,${t},${t + 0.99})'`
    );
}

function perSecond(draw) {
    return Array.from({ length: seconds }, (_, t) => draw(t)).flat();
}

function clock(t) {
    return `2026-01-15 10:20:${String(t).padStart(2, "0")}`;
}

function writeClip(name, filters) {
    const script = join(work, `${name}.filter`);
    writeFileSync(script, [...scene, ...filters].join(","));
    execFileSync(
        "ffmpeg",
        [
            ...["-y", "-hide_banner", "-loglevel", "error"],
            ...["-f", "lavfi", "-i", `color=c=black:s=1280x720:r=${fps}:d=${seconds}`],
            ...["-filter_script:v", script],
            ...["-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "24", "-g", String(fps * 2)],
            ...["-map_metadata", "-1", "-movflags", "+faststart"],
            resolve(directory, `${name}.mp4`),
        ],
        { stdio: "inherit" },
    );
}

const oneLine = perSecond((t) => [
    text(`${String(45 + (t % 5)).padStart(3, "0")}KM/H N:${lat(t).toFixed(4)} E:${lon(t).toFixed(4)}`, t, {
        x: 16,
        y: 684,
    }),
    text(clock(t), t, { x: "w-tw-16", y: 684 }),
]);

writeClip("overlay-coords", oneLine);
writeClip(
    "overlay-stacked",
    perSecond((t) => [
        text(`${lat(t).toFixed(5)} N`, t, { x: 24, y: 20, size: 26, face: boldFont }),
        text(`${lon(t).toFixed(5)} W`, t, { x: 24, y: 60, size: 26, face: boldFont }),
    ]),
);
writeClip("overlay-unreadable", [...oneLine, "gblur=sigma=5"]);
rmSync(work, { recursive: true, force: true });
