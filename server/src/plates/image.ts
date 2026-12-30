/** Packed 8-bit RGB pixels. */
export interface RgbImage {
    data: Uint8Array;
    width: number;
    height: number;
}

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Copies the part of `rect` inside the image. Null when nothing is inside. */
export function cropImage(image: RgbImage, rect: Rect): RgbImage | null {
    const left = Math.max(0, Math.round(rect.x));
    const top = Math.max(0, Math.round(rect.y));
    const right = Math.min(image.width, Math.round(rect.x + rect.w));
    const bottom = Math.min(image.height, Math.round(rect.y + rect.h));
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return null;
    const data = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += 1) {
        const start = ((top + y) * image.width + left) * 3;
        data.set(image.data.subarray(start, start + width * 3), y * width * 3);
    }
    return { data, width, height };
}

/** Bilinear resize with pixel centers aligned, like OpenCV's INTER_LINEAR. */
export function resizeBilinear(image: RgbImage, width: number, height: number): RgbImage {
    const data = new Uint8Array(width * height * 3);
    const scaleX = image.width / width;
    const scaleY = image.height / height;
    for (let y = 0; y < height; y += 1) {
        const sy = Math.min(image.height - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
        const y0 = Math.floor(sy);
        const y1 = Math.min(image.height - 1, y0 + 1);
        const fy = sy - y0;
        for (let x = 0; x < width; x += 1) {
            const sx = Math.min(image.width - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
            const x0 = Math.floor(sx);
            const x1 = Math.min(image.width - 1, x0 + 1);
            const fx = sx - x0;
            const a = (y0 * image.width + x0) * 3;
            const b = (y0 * image.width + x1) * 3;
            const c = (y1 * image.width + x0) * 3;
            const d = (y1 * image.width + x1) * 3;
            const out = (y * width + x) * 3;
            for (let k = 0; k < 3; k += 1) {
                const top = image.data[a + k]! * (1 - fx) + image.data[b + k]! * fx;
                const bottom = image.data[c + k]! * (1 - fx) + image.data[d + k]! * fx;
                data[out + k] = Math.round(top * (1 - fy) + bottom * fy);
            }
        }
    }
    return { data, width, height };
}

export function toGray(image: RgbImage): Float32Array {
    const gray = new Float32Array(image.width * image.height);
    for (let i = 0; i < gray.length; i += 1) {
        gray[i] = 0.299 * image.data[i * 3]! + 0.587 * image.data[i * 3 + 1]! + 0.114 * image.data[i * 3 + 2]!;
    }
    return gray;
}
