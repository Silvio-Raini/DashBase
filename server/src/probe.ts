import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProbeResult {
    durationSec: number | null;
    width: number | null;
    height: number | null;
}

export async function probeMedia(url: string): Promise<ProbeResult | null> {
    try {
        const { stdout } = await execFileAsync(
            "ffprobe",
            ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", url],
            { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
        );
        const parsed = JSON.parse(stdout) as {
            format?: { duration?: string };
            streams?: { codec_type?: string; width?: number; height?: number }[];
        };
        const video = parsed.streams?.find((stream) => stream.codec_type === "video");
        const duration = Number(parsed.format?.duration);
        return {
            durationSec: Number.isFinite(duration) ? duration : null,
            width: video?.width ?? null,
            height: video?.height ?? null,
        };
    } catch (err) {
        if (isMissing(err)) return null;
        return null;
    }
}

export async function posterJpeg(url: string): Promise<Uint8Array | null> {
    try {
        const { stdout } = await execFileAsync(
            "ffmpeg",
            [
                "-y",
                "-ss",
                "1",
                "-i",
                url,
                "-frames:v",
                "1",
                "-vf",
                "scale=640:-2",
                "-f",
                "image2",
                "-vcodec",
                "mjpeg",
                "pipe:1",
            ],
            { timeout: 60_000, maxBuffer: 5 * 1024 * 1024, encoding: "buffer" },
        );
        return new Uint8Array(stdout);
    } catch (err) {
        if (isMissing(err)) return null;
        return null;
    }
}

function isMissing(err: unknown): boolean {
    return typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "ENOENT";
}
