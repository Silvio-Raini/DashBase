import { type RgbImage, resizeBilinear, toGray } from "./image.js";

const MEASURE_W = 128;
const MEASURE_H = 32;

export interface CropQuality {
    /** Variance of the Laplacian on a fixed-size copy. */
    sharpness: number;
    /** Standard deviation of the brightness. */
    contrast: number;
    width: number;
    /** Higher is better for reading. */
    score: number;
}

/** Rates a crop by sharpness, contrast and pixel width. */
export function measureCrop(image: RgbImage): CropQuality {
    const gray = toGray(resizeBilinear(image, MEASURE_W, MEASURE_H));
    let sum = 0;
    let squares = 0;
    for (const value of gray) {
        sum += value;
        squares += value * value;
    }
    const mean = sum / gray.length;
    const contrast = Math.sqrt(Math.max(0, squares / gray.length - mean * mean));

    let lapSum = 0;
    let lapSquares = 0;
    let count = 0;
    // Skip the rim, where the plate border dominates.
    for (let y = 3; y < MEASURE_H - 3; y += 1) {
        for (let x = 6; x < MEASURE_W - 6; x += 1) {
            const i = y * MEASURE_W + x;
            const lap = gray[i - 1]! + gray[i + 1]! + gray[i - MEASURE_W]! + gray[i + MEASURE_W]! - 4 * gray[i]!;
            lapSum += lap;
            lapSquares += lap * lap;
            count += 1;
        }
    }
    const lapMean = lapSum / count;
    const sharpness = Math.max(0, lapSquares / count - lapMean * lapMean);
    // Detail beyond the model's input width adds nothing.
    const sizeFactor = Math.min(image.width, 256) / 256;
    const score = Math.sqrt(sharpness) * sizeFactor * (0.5 + Math.min(contrast, 60) / 120);
    return { sharpness, contrast, width: image.width, score };
}
