#!/usr/bin/env node
// Generate synthetic recordings with car-like plates the detector can find
// and invented characters the plate reader can read.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = resolve(root, "tests/testdata/plate-read");
const fps = 10;
const frames = 20;
const font = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf";
mkdirSync(directory, { recursive: true });

await writeClip({
    name: "berlin-plate",
    width: 640,
    height: 360,
    plates: [{ x: 220, y: 230, scale: 1, text: "B AB 1234", textX: 250, textY: 242, fontSize: 32 }],
    source: "Generated from mathematical colors, a fictional car shape and the invented plate text `B AB 1234`.",
});
await writeClip({
    name: "two-plates",
    width: 1280,
    height: 360,
    plates: [
        { x: 220, y: 230, scale: 1, text: "B AB 1234", textX: 250, textY: 242, fontSize: 32 },
        { x: 860, y: 230, scale: 1, text: "M XY 987", textX: 900, textY: 242, fontSize: 32 },
    ],
    source: "Generated from mathematical colors, two fictional car shapes and the invented plate texts `B AB 1234` and `M XY 987`.",
});

writeBandCrop();
writeTextCrop({
    name: "road-sign-crop",
    title: "Synthetic road sign crop fixture",
    size: "360x120",
    background: "0xF5BE14",
    color: "0x141414",
    fontSize: 64,
    text: "Feggia",
    source: "Generated from flat colors and the invented place name `Feggia` in mixed case, as on a town sign.",
});
writeTextCrop({
    name: "vanity-crop",
    title: "Synthetic vanity plate crop fixture",
    size: "480x110",
    background: "0xF0F0F0",
    color: "black",
    fontSize: 80,
    text: "ROCKET",
    source: "Generated from flat colors and the letter-only plate text `ROCKET`.",
});

function writeTextCrop({ name, title, size, background, color, fontSize, text, source }) {
    const output = resolve(directory, `${name}.png`);
    const filter = [
        `drawbox=x=4:y=4:w=iw-8:h=ih-8:color=${color}:t=4`,
        `drawtext=fontfile=${font}:text='${text}':fontsize=${fontSize}:fontcolor=${color}:x=(w-tw)/2:y=(h-th)/2`,
    ].join(",");
    execFileSync("ffmpeg", [
        ...["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${background}:s=${size}`],
        ...["-vf", filter, "-frames:v", "1", output],
    ]);
    writeFileSync(
        `${output}.source.md`,
        [
            `# ${title}`,
            "",
            "Source: [generator](../../../scripts/make-plate-read-fixture.mjs).",
            "",
            source,
            "It contains no real recording, person, vehicle, GPS or external source material.",
            "The repository license applies.",
            "",
        ].join("\n"),
    );
}

/** A French-style crop with a country code on the left and a region code on the right. */
function writeBandCrop() {
    const output = resolve(directory, "two-band-crop.png");
    const text = (value, size, color, x, y) =>
        `drawtext=fontfile=${font}:text='${value}':fontsize=${size}:fontcolor=${color}:x=${x}:y=${y}`;
    const filter = [
        "drawbox=x=0:y=0:w=50:h=110:color=0x003399:t=fill",
        "drawbox=x=470:y=0:w=50:h=110:color=0x003399:t=fill",
        "drawbox=x=470:y=0:w=50:h=50:color=0xF0C000:t=fill",
        text("AB-123-CD", 72, "black", "(w-tw)/2", "(h-th)/2"),
        text("F", 30, "white", "25-tw/2", 70),
        text("75", 30, "white", "495-tw/2", 70),
    ].join(",");
    execFileSync("ffmpeg", [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=0xF0F0F0:s=520x110",
        "-vf",
        filter,
        "-frames:v",
        "1",
        output,
    ]);
    writeFileSync(
        `${output}.source.md`,
        [
            "# Synthetic plate crop fixture",
            "",
            "Source: [generator](../../../scripts/make-plate-read-fixture.mjs).",
            "",
            "Generated from flat colors and the invented plate text `AB-123-CD`, with `F` in the left band and `75` in the right band.",
            "It contains no real recording, person, vehicle, GPS or external source material.",
            "The repository license applies.",
            "",
        ].join("\n"),
    );
}

async function writeClip({ name, width, height, plates, source }) {
    const rawPath = resolve(directory, `${name}.raw.mp4`);
    const output = resolve(directory, `${name}.mp4`);
    const encoder = spawn(
        "ffmpeg",
        [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pixel_format",
            "rgb24",
            "-video_size",
            `${width}x${height}`,
            "-framerate",
            String(fps),
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "12",
            rawPath,
        ],
        { stdio: ["pipe", "ignore", "inherit"] },
    );
    const completion = once(encoder, "close");
    for (let frame = 0; frame < frames; frame++) {
        const pixels = Buffer.alloc(width * height * 3);
        const rect = (x, y, w, h, color) => {
            for (let yy = Math.max(0, y); yy < Math.min(height, y + h); yy++) {
                for (let xx = Math.max(0, x); xx < Math.min(width, x + w); xx++) {
                    const offset = (yy * width + xx) * 3;
                    pixels[offset] = color[0];
                    pixels[offset + 1] = color[1];
                    pixels[offset + 2] = color[2];
                }
            }
        };
        for (let y = 0; y < height; y++) {
            const value = y < 160 ? 155 + Math.floor(y / 8) : 65 + Math.floor(y / 20);
            rect(0, y, width, 1, y < 160 ? [value - 25, value, value + 35] : [value, value, value]);
        }
        rect(0, 145, width, 20, [73, 93, 56]);
        for (const plate of plates) drawCar(rect, plate.x, plate.y, plate.scale);
        if (!encoder.stdin.write(pixels)) await once(encoder.stdin, "drain");
    }
    encoder.stdin.end();
    const [exitCode] = await completion;
    if (exitCode !== 0) throw new Error(`ffmpeg failed with exit code ${exitCode}`);
    const draw = plates
        .map(
            (plate) =>
                `drawtext=fontfile=${font}:text='${plate.text}':fontsize=${plate.fontSize}:fontcolor=black:x=${plate.textX}:y=${plate.textY}`,
        )
        .join(",");
    execFileSync(
        "ffmpeg",
        [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            rawPath,
            "-vf",
            draw,
            "-an",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "12",
            "-movflags",
            "+faststart",
            output,
        ],
        { stdio: "inherit" },
    );
    execFileSync("rm", ["-f", rawPath]);
    writeFileSync(
        resolve(directory, `${name}.mp4.source.md`),
        [
            "# Synthetic plate reading fixture",
            "",
            "Source: [generator](../../../scripts/make-plate-read-fixture.mjs).",
            "",
            source,
            "It contains no real recording, person, vehicle, GPS or external source material.",
            "The repository license applies. This checks that the server reader stores a reading;",
            "it is not an accuracy benchmark for dashcam footage.",
            "",
        ].join("\n"),
    );
}

function drawCar(rect, x, y, scale) {
    const s = (value) => Math.round(value * scale);
    rect(x - s(70), y - s(110), s(300), s(170), [28, 29, 32]);
    rect(x - s(52), y - s(128), s(264), s(78), [145, 151, 156]);
    rect(x - s(40), y - s(118), s(240), s(60), [37, 50, 61]);
    for (let row = 0; row < s(90); row++) {
        const shade = 204 - Math.floor(row * 0.7);
        rect(x - s(70), y - s(40) + row, s(300), 1, [shade, shade + 3, shade + 5]);
    }
    rect(x - s(64), y - s(22), s(42), s(20), [183, 30, 29]);
    rect(x + s(182), y - s(22), s(42), s(20), [183, 30, 29]);
    rect(x - s(6), y - s(6), s(232), s(68), [41, 43, 46]);
    rect(x, y, s(220), s(56), [238, 237, 219]);
    rect(x + s(3), y + s(3), s(16), s(50), [30, 61, 143]);
}
