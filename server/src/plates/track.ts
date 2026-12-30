import { type FollowFrame, type FollowMotion, PlateFollower } from "./follow.js";
import { iouOf, type RawDetection } from "./geometry.js";
import { canBridge, growthOf, shiftOf } from "./history.js";
import { cropImage, type Rect, type RgbImage } from "./image.js";
import { type CropQuality, measureCrop } from "./quality.js";
import type { PlateBoxSample } from "./types.js";

/** Narrower plates are too small to read reliably. */
export const MIN_READ_WIDTH_PX = 64;
/** Crops kept per track for reading. */
export const BEST_CROPS = 5;
const MAX_GAP_SEC = 2.5;
const MIN_IOU = 0.1;
const MAX_SIZE_RATIO = 1.8;
/** Smaller plates are not followed; they are far from readable. */
const MIN_FOLLOW_WIDTH_PX = 40;
const MAX_FOLLOWERS = 8;
/** How long a plate is followed without a detection. */
const MAX_COAST_SEC = 1.5;
/** How far the path reaches before the first and after the last detection. */
const MAX_REACH_SEC = 1;
const MIN_REACH_SCORE = 0.7;
/** A followed plate this close to a detection, in plate widths, is the same plate. */
const MAX_LINK_SHIFT = 0.75;
const MAX_LINK_GROWTH = 1.8;
const MIN_STAYED_IOU = 0.3;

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
    /** Times of the first and last detection; samples outside are followed only. */
    seen?: { startSec: number; endSec: number };
}

interface Step extends PlateBoxSample {
    score: number;
}

interface OpenTrack extends PlateTrack {
    last: RawDetection;
    firstT: number;
    lastT: number;
    detections: number;
    vx: number;
    vy: number;
    follower: PlateFollower | null;
    /** Path followed since the last detection. */
    coast: Step[];
    hasLeft: boolean;
    isTaken: boolean;
}

interface Pair {
    track: OpenTrack;
    index: number;
    score: number;
}

/**
 * Follows plate boxes across sampled frames. With gray frames between the
 * samples it follows the picture itself, which links fast plates and keeps
 * two cars that pass the same spot apart.
 */
export class PlateTracker {
    private open: OpenTrack[] = [];
    private readonly done: PlateTrack[] = [];
    private nextId = 1;
    private recent: FollowFrame[] = [];
    private scaleX = 1;
    private scaleY = 1;
    private frameW = 0;
    private frameH = 0;

    /** Takes every gray frame in time order, the one of a sampled time before `update`. */
    advance(frame: FollowFrame): void {
        this.recent.push(frame);
        while (frame.t - this.recent[0]!.t > MAX_COAST_SEC + 1e-6) this.recent.shift();
        for (const track of this.open) {
            const follower = track.follower;
            if (!follower) continue;
            if (frame.t - track.lastT > MAX_COAST_SEC + 1e-6) {
                track.follower = null;
                continue;
            }
            if (follower.step(frame)) {
                track.coast.push({ t: frame.t, ...this.toFrame(follower.box), score: follower.score });
            } else {
                track.hasLeft = follower.loss === "left";
                track.follower = null;
            }
        }
    }

    update(t: number, frame: RgbImage, boxes: readonly RawDetection[]): void {
        this.closeStale(t);
        const latest = this.recent[this.recent.length - 1];
        const gray = latest && Math.abs(latest.t - t) < 1e-6 ? latest : null;
        if (gray) {
            this.frameW = frame.width;
            this.frameH = frame.height;
            this.scaleX = gray.width / frame.width;
            this.scaleY = gray.height / frame.height;
        }
        const usedTracks = new Set<OpenTrack>();
        const usedBoxes = new Set<number>();
        const claim = (pairs: Pair[], link: (track: OpenTrack, box: RawDetection, index: number) => void) => {
            pairs.sort((a, b) => b.score - a.score);
            for (const { track, index } of pairs) {
                if (usedTracks.has(track) || usedBoxes.has(index)) continue;
                usedTracks.add(track);
                usedBoxes.add(index);
                link(track, boxes[index]!, index);
            }
        };
        const pairsBy = (score: (track: OpenTrack, box: RawDetection, index: number) => number): Pair[] => {
            const pairs: Pair[] = [];
            for (const track of this.open) {
                if (usedTracks.has(track) || track.isTaken) continue;
                boxes.forEach((box, index) => {
                    if (usedBoxes.has(index)) return;
                    const value = score(track, box, index);
                    if (value > 0) pairs.push({ track, index, score: value });
                });
            }
            return pairs;
        };

        if (gray) {
            claim(
                pairsBy((track, box) => (track.follower ? linkScore(this.toFrame(track.follower.box), box) : 0)),
                (track, box) => {
                    const reached = track.coast[track.coast.length - 1];
                    if (reached) track.samples.push(...settle(track.coast.slice(0, -1), track.lastT, reached, box));
                    this.follow(track, box, t, frame, gray);
                },
            );
        }

        const back = new Map<number, Step[]>();
        if (gray) {
            const order = boxes
                .map((box, index) => ({ box, index }))
                .filter(({ box, index }) => !usedBoxes.has(index) && box.w >= MIN_READ_WIDTH_PX)
                .sort((a, b) => b.box.w - a.box.w)
                .slice(0, MAX_FOLLOWERS);
            const isWaiting = this.open.some((track) => !usedTracks.has(track) && !track.hasLeft && !track.isTaken);
            for (const { box, index } of order) {
                back.set(index, this.traceBack(box, isWaiting ? MAX_COAST_SEC : MAX_REACH_SEC));
            }
            claim(
                pairsBy((track, _box, index) => {
                    const path = back.get(index);
                    return path && !track.hasLeft ? (meeting(track, path)?.score ?? 0) : 0;
                }),
                (track, box, index) => {
                    const path = back.get(index)!;
                    const met = meeting(track, path)!;
                    const after = settle(path.slice(0, met.at), t, path[met.at]!, met.point).reverse();
                    track.samples.push(...track.coast.filter((step) => step.t <= met.point.t).map(plain), ...after);
                    this.follow(track, box, t, frame, gray);
                },
            );
        }

        claim(
            pairsBy((track, box) => {
                if (!gray) return matchScore(track.last, predict(track, t), box);
                // A plate still followed elsewhere is another one.
                if (track.follower) return 0;
                const from = track.coast[track.coast.length - 1] ?? { t: track.lastT, ...track.last };
                // Near the edge only a plate that stayed in place counts.
                if (track.hasLeft) return iouOf(from, box) >= MIN_STAYED_IOU ? iouOf(from, box) : 0;
                return canBridge(from, { t, ...box }) ? matchScore(track.last, predict(track, t), box) : 0;
            }),
            (track, box) => {
                track.samples.push(...track.coast.map(plain));
                this.follow(track, box, t, frame, gray);
            },
        );

        boxes.forEach((box, index) => {
            if (usedBoxes.has(index)) return;
            const track: OpenTrack = {
                id: this.nextId++,
                samples: this.leadIn(back.get(index) ?? []),
                crops: [],
                last: box,
                firstT: t,
                lastT: t,
                detections: 0,
                vx: 0,
                vy: 0,
                follower: null,
                coast: [],
                hasLeft: false,
                isTaken: false,
            };
            record(track, box, t, frame);
            if (gray) track.follower = this.startFollower(gray, box);
            usedTracks.add(track);
            this.open.push(track);
        });

        if (gray) this.limitFollowers(boxes, usedTracks);
    }

    finish(): PlateTrack[] {
        this.closeStale(Number.POSITIVE_INFINITY);
        this.recent = [];
        return [...this.done].sort((a, b) => a.id - b.id);
    }

    private closeStale(t: number): void {
        this.open = this.open.filter((track) => {
            if (t - track.lastT <= MAX_GAP_SEC) return true;
            if (track.crops.length > 0) {
                const tail = reach(track.coast, track.lastT);
                this.done.push({
                    id: track.id,
                    samples: [...track.samples, ...tail].map((sample) => this.clamp(sample)),
                    crops: track.crops,
                    seen: { startSec: track.firstT, endSec: track.lastT },
                });
            }
            return false;
        });
    }

    private follow(track: OpenTrack, box: RawDetection, t: number, frame: RgbImage, gray: FollowFrame | null): void {
        const motion = track.follower?.motion;
        follow(track, box, t, frame);
        track.coast = [];
        track.hasLeft = false;
        track.follower = gray ? this.startFollower(gray, box, motion) : null;
    }

    private startFollower(gray: FollowFrame, box: Rect, motion?: FollowMotion): PlateFollower | null {
        if (box.w < MIN_FOLLOW_WIDTH_PX) return null;
        const scaled = {
            x: box.x * this.scaleX,
            y: box.y * this.scaleY,
            w: box.w * this.scaleX,
            h: box.h * this.scaleY,
        };
        return new PlateFollower(gray, scaled, motion);
    }

    /** Path of a plate before the latest gray frame, latest step first. */
    private traceBack(box: Rect, seconds: number): Step[] {
        const start = this.recent[this.recent.length - 1]!;
        const follower = this.startFollower(start, box);
        const path: Step[] = [];
        if (!follower) return path;
        for (let i = this.recent.length - 2; i >= 0; i -= 1) {
            const frame = this.recent[i]!;
            if (start.t - frame.t > seconds + 1e-6 || !follower.step(frame)) break;
            const step = { t: frame.t, ...this.toFrame(follower.box), score: follower.score };
            path.push(step);
            if (seconds <= MAX_REACH_SEC && (step.w < MIN_READ_WIDTH_PX || step.score < MIN_REACH_SCORE)) break;
        }
        return path;
    }

    private leadIn(path: readonly Step[]): PlateBoxSample[] {
        const start = this.recent[this.recent.length - 1];
        if (!start || path.length === 0) return [];
        const kept: PlateBoxSample[] = [];
        for (const step of reach(path, start.t)) {
            // Stop where the path runs into another plate's.
            if (this.open.some((track) => isOnPath(track, step))) break;
            kept.push(step);
        }
        return kept.reverse();
    }

    private limitFollowers(boxes: readonly RawDetection[], linked: Set<OpenTrack>): void {
        const live = this.open.filter((track) => track.follower);
        for (const track of live) {
            if (linked.has(track)) continue;
            const at = this.toFrame(track.follower!.box);
            // A coasting path that slid onto a detected plate has lost its own.
            const taken = track.coast.findIndex((step) =>
                this.open.some((other) => other !== track && linked.has(other) && isOnPath(other, step)),
            );
            if (taken >= 0 || boxes.some((box) => iouOf(box, at) > 0.3)) {
                track.coast.length = taken >= 0 ? taken : Math.max(0, track.coast.length - 1);
                track.follower = null;
                track.isTaken = true;
            }
        }
        live.filter((track) => track.follower)
            .sort((a, b) => b.lastT - a.lastT || b.last.w - a.last.w)
            .slice(MAX_FOLLOWERS)
            .forEach((track) => {
                track.follower = null;
            });
    }

    private toFrame(box: Rect): Rect {
        return { x: box.x / this.scaleX, y: box.y / this.scaleY, w: box.w / this.scaleX, h: box.h / this.scaleY };
    }

    private clamp(sample: PlateBoxSample): PlateBoxSample {
        if (this.frameW === 0) return sample;
        const x = Math.max(0, sample.x);
        const y = Math.max(0, sample.y);
        const w = Math.min(this.frameW, sample.x + sample.w) - x;
        const h = Math.min(this.frameH, sample.y + sample.h) - y;
        return w > 0 && h > 0 ? { t: sample.t, x, y, w, h } : sample;
    }
}

function linkScore(followed: Rect, box: Rect): number {
    const shift = shiftOf(followed, box);
    if (shift > MAX_LINK_SHIFT || growthOf(followed, box) > MAX_LINK_GROWTH) return 0;
    return 1 + (MAX_LINK_SHIFT - shift);
}

/** Where a path traced back from a detection meets the path of a track. */
function meeting(track: OpenTrack, path: readonly Step[]): { at: number; point: PlateBoxSample; score: number } | null {
    const own: PlateBoxSample[] = [plain({ ...track.last, t: track.lastT }), ...track.coast];
    const byTime = new Map(own.map((point) => [Math.round(point.t * 1000), point]));
    for (let at = 0; at < path.length; at += 1) {
        const point = byTime.get(Math.round(path[at]!.t * 1000));
        if (!point) continue;
        const score = linkScore(path[at]!, point);
        return score > 0 ? { at, point, score } : null;
    }
    return null;
}

function isOnPath(track: OpenTrack, step: PlateBoxSample): boolean {
    for (const list of [track.coast, track.samples]) {
        for (let i = list.length - 1; i >= 0; i -= 1) {
            const point = list[i]!;
            if (point.t < step.t - 1e-6) break;
            if (Math.abs(point.t - step.t) < 1e-6) return iouOf(point, step) > 0.3;
        }
    }
    return false;
}

/**
 * Spreads the difference between where a followed path arrived and the known
 * box there over the path, so it joins both ends without a jump.
 */
function settle(
    path: readonly PlateBoxSample[],
    anchorT: number,
    reached: PlateBoxSample,
    known: Rect,
): PlateBoxSample[] {
    const span = reached.t - anchorT;
    if (span === 0) return path.map(plain);
    const dx = known.x + known.w / 2 - (reached.x + reached.w / 2);
    const dy = known.y + known.h / 2 - (reached.y + reached.h / 2);
    const gw = Math.log(known.w / reached.w);
    const gh = Math.log(known.h / reached.h);
    return path.map((step) => {
        const share = (step.t - anchorT) / span;
        const w = step.w * Math.exp(gw * share);
        const h = step.h * Math.exp(gh * share);
        const cx = step.x + step.w / 2 + dx * share;
        const cy = step.y + step.h / 2 + dy * share;
        return { t: step.t, x: cx - w / 2, y: cy - h / 2, w, h };
    });
}

/** The trustworthy part of a path beyond the detections, nearest step first. */
function reach(path: readonly Step[], fromT: number): PlateBoxSample[] {
    const kept: PlateBoxSample[] = [];
    for (const step of path) {
        if (Math.abs(step.t - fromT) > MAX_REACH_SEC + 1e-6) break;
        if (step.score < MIN_REACH_SCORE || step.w < MIN_READ_WIDTH_PX) break;
        kept.push(plain(step));
    }
    return kept;
}

function plain({ t, x, y, w, h }: PlateBoxSample): PlateBoxSample {
    return { t, x, y, w, h };
}

function predict(track: OpenTrack, t: number): RawDetection {
    const dt = t - track.lastT;
    return { ...track.last, x: track.last.x + track.vx * dt, y: track.last.y + track.vy * dt };
}

function matchScore(last: RawDetection, predicted: RawDetection, box: RawDetection): number {
    if (!(growthOf(box, last) <= MAX_SIZE_RATIO)) return 0;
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
        const blend = track.detections > 1 ? 0.5 : 1;
        track.vx += (vx - track.vx) * blend;
        track.vy += (vy - track.vy) * blend;
    }
    track.last = box;
    track.lastT = t;
    record(track, box, t, frame);
}

function record(track: OpenTrack, box: RawDetection, t: number, frame: RgbImage): void {
    track.detections += 1;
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
