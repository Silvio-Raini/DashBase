/** Uncompressed 24-bit BMP so OCR can read a crop without another image library. */
export function rgbCropToBmp(
    rgb: Uint8Array,
    frameW: number,
    frameH: number,
    x: number,
    y: number,
    w: number,
    h: number,
): Uint8Array {
    const left = Math.max(0, Math.floor(x));
    const top = Math.max(0, Math.floor(y));
    const width = Math.max(1, Math.min(frameW - left, Math.ceil(w)));
    const height = Math.max(1, Math.min(frameH - top, Math.ceil(h)));
    const scale = height < 80 ? Math.ceil(80 / height) : 1;
    const outW = width * scale;
    const outH = height * scale;
    const rowStride = Math.ceil((outW * 3) / 4) * 4;
    const pixelBytes = rowStride * outH;
    const out = new Uint8Array(54 + pixelBytes);
    const view = new DataView(out.buffer);
    out[0] = 0x42;
    out[1] = 0x4d;
    view.setUint32(2, out.byteLength, true);
    view.setUint32(10, 54, true);
    view.setUint32(14, 40, true);
    view.setInt32(18, outW, true);
    view.setInt32(22, outH, true);
    view.setUint16(26, 1, true);
    view.setUint16(28, 24, true);
    view.setUint32(34, pixelBytes, true);
    for (let row = 0; row < outH; row++) {
        const srcY = top + (outH - 1 - row) / scale;
        const sampleY = Math.min(frameH - 1, Math.max(0, Math.floor(srcY)));
        let dst = 54 + row * rowStride;
        for (let col = 0; col < outW; col++) {
            const sampleX = Math.min(frameW - 1, left + Math.floor(col / scale));
            const src = (sampleY * frameW + sampleX) * 3;
            out[dst] = rgb[src + 2]!;
            out[dst + 1] = rgb[src + 1]!;
            out[dst + 2] = rgb[src]!;
            dst += 3;
        }
    }
    return out;
}
