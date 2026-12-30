/** Places a hand-entered plate when the owner did not mark a box. */
export function defaultManualPlateBox(
    width: number | null,
    height: number | null,
    index: number,
): { boxX: number; boxY: number; boxW: number; boxH: number } {
    const frameW = width && width > 0 ? width : 640;
    const frameH = height && height > 0 ? height : 360;
    const boxW = Math.max(40, frameW * 0.28);
    const boxH = Math.max(16, frameH * 0.12);
    const shift = (index % 3) * boxW * 0.3;
    return {
        boxX: Math.max(0, Math.min(frameW - boxW, (frameW - boxW) / 2 + shift - boxW * 0.3)),
        boxY: Math.max(0, Math.min(frameH - boxH, frameH * 0.62)),
        boxW,
        boxH,
    };
}

export function defaultManualPlateSpan(
    durationSec: number | null,
    startSec: number | undefined,
    endSec: number | undefined,
): { startSec: number; endSec: number } {
    const duration = durationSec && durationSec > 0 ? durationSec : null;
    const start = Number.isFinite(startSec) ? Math.max(0, startSec!) : 0;
    const fallbackEnd = duration ?? Math.max(start, start + 3);
    const end = Number.isFinite(endSec) ? Math.max(start, endSec!) : fallbackEnd;
    if (duration != null) {
        return { startSec: Math.min(start, duration), endSec: Math.min(Math.max(end, start), duration) };
    }
    return { startSec: start, endSec: Math.max(end, start) };
}
