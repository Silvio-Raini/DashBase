/** A rectangle to hide in the rendered clip. Coordinates are fractions of the
 *  frame; times are seconds on the source recording. */
export interface BlurBox {
    startSec: number;
    endSec: number;
    x: number;
    y: number;
    w: number;
    h: number;
    style: "blur" | "pixelate" | "fill";
}

export interface RenderPayload {
    sourceAssetId: string;
    startSec: number;
    /** null keeps the recording to its end. */
    endSec: number | null;
    blur: BlurBox[];
}

const BOX_CAP = 200;
const STYLES = new Set<BlurBox["style"]>(["blur", "pixelate", "fill"]);
const PAINT_ORDER: Record<BlurBox["style"], number> = { blur: 0, pixelate: 1, fill: 2 };

export function readBlurBoxes(value: unknown): BlurBox[] {
    if (!Array.isArray(value)) return [];
    const boxes: BlurBox[] = [];
    for (const item of value) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        const startSec = finite(row.startSec);
        const endSec = finite(row.endSec);
        const x = finite(row.x);
        const y = finite(row.y);
        const w = finite(row.w);
        const h = finite(row.h);
        const style = typeof row.style === "string" && STYLES.has(row.style as BlurBox["style"]) ? row.style : "blur";
        if (startSec == null || endSec == null || x == null || y == null || w == null || h == null) continue;
        if (startSec < 0 || endSec <= startSec) continue;
        const left = clamp01(x);
        const top = clamp01(y);
        const right = clamp01(x + w);
        const bottom = clamp01(y + h);
        if (right - left < 0.002 || bottom - top < 0.002) continue;
        boxes.push({
            startSec,
            endSec,
            x: left,
            y: top,
            w: right - left,
            h: bottom - top,
            style: style as BlurBox["style"],
        });
        if (boxes.length >= BOX_CAP) break;
    }
    return boxes;
}

export function readRenderPayload(value: unknown): RenderPayload | null {
    if (!value || typeof value !== "object") return null;
    const row = value as Record<string, unknown>;
    if (typeof row.sourceAssetId !== "string" || !row.sourceAssetId) return null;
    const startSec = Math.max(0, finite(row.startSec) ?? 0);
    const endSec = row.endSec == null ? null : finite(row.endSec);
    if (endSec != null && endSec <= startSec) return null;
    return { sourceAssetId: row.sourceAssetId, startSec, endSec, blur: readBlurBoxes(row.blur) };
}

/**
 * ffmpeg filter graph that hides every box while it is active. Box times are
 * shifted to the clip (`offsetSec` is the cut start). Expressions use the frame
 * size, so no probe is needed. Pixelated covers round up and may overhang a
 * few pixels; over-covering is the safe direction for a privacy blur.
 */
export function blurFilterGraph(boxes: readonly BlurBox[], offsetSec: number): string | null {
    const shifted = boxes
        .map((box) => ({ ...box, startSec: box.startSec - offsetSec, endSec: box.endSec - offsetSec }))
        .filter((box) => box.endSec > 0)
        .sort((a, b) => PAINT_ORDER[a.style] - PAINT_ORDER[b.style]);
    if (shifted.length === 0) return null;
    const covers = shifted.filter((box) => box.style !== "fill");
    const fills = shifted.filter((box) => box.style === "fill");
    const parts: string[] = [];
    let current = "base";
    if (covers.length > 0) {
        const labels = covers.map((_, index) => `s${index}`);
        parts.push(`[0:v]split=${covers.length + 1}[base]${labels.map((label) => `[${label}]`).join("")}`);
        covers.forEach((box, index) => {
            const crop = `crop=w=iw*${num(box.w)}:h=ih*${num(box.h)}:x=iw*${num(box.x)}:y=ih*${num(box.y)}`;
            const effect =
                box.style === "pixelate"
                    ? "scale=w=ceil(iw/16):h=ceil(ih/16):flags=area,scale=w=iw*16:h=ih*16:flags=neighbor"
                    : "boxblur=luma_radius=min(w\\,h)/5:luma_power=2:chroma_radius=min(cw\\,ch)/5:chroma_power=2";
            parts.push(`[s${index}]${crop},${effect}[b${index}]`);
            const next = `v${index}`;
            parts.push(
                `[${current}][b${index}]overlay=x=main_w*${num(box.x)}:y=main_h*${num(box.y)}:enable=${between(box)}[${next}]`,
            );
            current = next;
        });
    } else {
        parts.push("[0:v]null[base]");
    }
    if (fills.length > 0) {
        const boxesChain = fills
            .map(
                (box) =>
                    `drawbox=x=iw*${num(box.x)}:y=ih*${num(box.y)}:w=iw*${num(box.w)}:h=ih*${num(box.h)}:color=black:t=fill:enable=${between(box)}`,
            )
            .join(",");
        parts.push(`[${current}]${boxesChain}[vout]`);
    } else {
        parts.push(`[${current}]null[vout]`);
    }
    return parts.join(";");
}

function between(box: BlurBox): string {
    return `between(t\\,${num(Math.max(0, box.startSec))}\\,${num(box.endSec)})`;
}

function num(value: number): string {
    return Number(value.toFixed(4)).toString();
}

function finite(value: unknown): number | null {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : null;
}

function clamp01(value: number): number {
    return Math.min(1, Math.max(0, value));
}
