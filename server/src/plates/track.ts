import { iouOf, type RawDetection } from "./geometry.js";
import { cropImage, type RgbImage } from "./image.js";
import { type CropQuality, measureCrop } from "./quality.js";
import type { PlateBoxSample } from "./types.js";

/** Narrower plates are too small to read reliably. */
export const MIN_READ_WIDTH_PX = 64;
/** Crops kept per track for reading. */
export const BEST_CROPS = 5;
const MAX_GAP_SEC = 2.5;
const MIN_IOU = 0.1;
const MAX_SIZE_RATIO = 1.8;

export interface TrackCrop {
    t: number;
    box: RawDetection;
    image: RgbImage;
    quality: CropQuality;
}

export interface PlateTrack {
    id: number;
    samples: PlateBoxSample[];
    /** Best crops first. */
    crops: TrackCrop[];
}

interface OpenTrack extends PlateTrack {
    last: RawDetection;
    lastT: number;
    vx: number;
    vy: number;
}

/** Follows plate boxes across sampled frames by overlap with their predicted position. */
export class PlateTracker {
    private open: OpenTrack[] = [];
    private readonly done: PlateTrack[] = [];
    private nextId = 1;

    update(t: number, frame: RgbImage, boxes: readonly RawDetection[]): void {
        this.closeStale(t);
        const pairs: { track: OpenTrack; index: number; score: number }[] = [];
        for (const track of this.open) {
            const predicted = predict(track, t);
            boxes.forEach((box, index) => {
                const score = matchScore(track.last, predicted, box);
                if (score > 0) pairs.push({ track, index, score });
            });
        }
        pairs.sort((a, b) => b.score - a.score);
        const usedTracks = new Set<OpenTrack>();
        const usedBoxes = new Set<number>();
        for (const { track, index } of pairs) {
            if (usedTracks.has(track) || usedBoxes.has(index)) continue;
            usedTracks.add(track);
            usedBoxes.add(index);
            follow(track, boxes[index]!, t, frame);
        }
        boxes.forEach((box, index) => {
            if (usedBoxes.has(index)) return;
            const track: OpenTrack = { id: this.nextId++, samples: [], crops: [], last: box, lastT: t, vx: 0, vy: 0 };
            record(track, box, t, frame);
            this.open.push(track);
        });
    }

    finish(): PlateTrack[] {
        this.closeStale(Number.POSITIVE_INFINITY);
        return [...this.done].sort((a, b) => a.id - b.id);
    }

    private closeStale(t: number): void {
        this.open = this.open.filter((track) => {
            if (t - track.lastT <= MAX_GAP_SEC) return true;
            if (track.crops.length > 0) this.done.push({ id: track.id, samples: track.samples, crops: track.crops });
            return false;
        });
    }
}

function predict(track: OpenTrack, t: number): RawDetection {
    const dt = t - track.lastT;
    return { ...track.last, x: track.last.x + track.vx * dt, y: track.last.y + track.vy * dt };
}

function matchScore(last: RawDetection, predicted: RawDetection, box: RawDetection): number {
    const ratio = Math.max(box.w / last.w, last.w / box.w);
    if (!(ratio <= MAX_SIZE_RATIO)) return 0;
    const overlap = Math.max(iouOf(last, box), iouOf(predicted, box));
    if (overlap >= MIN_IOU) return 1 + overlap;
    // At two samples a second a passing plate can move clear of its last box.
    // Overlap of enlarged boxes still links it.
    const loose = Math.max(iouOf(grow(last), grow(box)), iouOf(grow(predicted), grow(box)));
    return loose >= 0.2 ? loose : 0;
}

function grow(box: RawDetection): RawDetection {
    return { ...box, x: box.x - box.w * 0.75, y: box.y - box.h, w: box.w * 2.5, h: box.h * 3 };
}

function follow(track: OpenTrack, box: RawDetection, t: number, frame: RgbImage): void {
    const dt = t - track.lastT;
    if (dt > 0) {
        const vx = (box.x + box.w / 2 - (track.last.x + track.last.w / 2)) / dt;
        const vy = (box.y + box.h / 2 - (track.last.y + track.last.h / 2)) / dt;
        const blend = track.samples.length > 1 ? 0.5 : 1;
        track.vx += (vx - track.vx) * blend;
        track.vy += (vy - track.vy) * blend;
    }
    track.last = box;
    track.lastT = t;
    record(track, box, t, frame);
}

function record(track: OpenTrack, box: RawDetection, t: number, frame: RgbImage): void {
    track.samples.push({ t, x: round(box.x), y: round(box.y), w: round(box.w), h: round(box.h) });
    if (box.w < MIN_READ_WIDTH_PX) return;
    const image = cropImage(frame, box);
    if (!image) return;
    const quality = measureCrop(image);
    // A plate cut by the frame edge reads incompletely.
    const isCut = box.x <= 1 || box.x + box.w >= frame.width - 1;
    if (isCut) quality.score *= 0.3;
    track.crops.push({ t, box, image, quality });
    track.crops.sort((a, b) => b.quality.score - a.quality.score || a.t - b.t);
    if (track.crops.length > BEST_CROPS) track.crops.length = BEST_CROPS;
}

function round(value: number): number {
    return Math.round(value * 10) / 10;
}
