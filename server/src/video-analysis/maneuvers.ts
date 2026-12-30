// Adds maneuver hints to finished analysis frames: solid lines with their
// status, turn signals and the lane changes they announce.

import type { CameraFacing } from "./analyzer.js";
import type { Rect } from "./image.js";
import { predictLaneChange } from "./lane-change.js";
import { layoutOf, type RoadLayout, toBox, type VehiclePath, type VehicleSample } from "./road-layout.js";
import { findSolidLines } from "./solid-lines.js";
import { type DenseSource, findTurnSignals, type VehicleBlink } from "./turn-signals.js";
import type { AnalysisBox, AnalysisFrame, SignalSide, TurnSignal } from "./types.js";

/** Smallest lamp box, in shares of the vehicle's width and height. */
const MIN_LAMP = { w: 0.14, h: 0.12 };

export interface ManeuverInput {
    width: number;
    height: number;
    facing: CameraFacing;
    isMoving?: (index: number) => boolean;
}

/** Looks for turn signals in a denser pass and writes all hints into `frames`. */
export async function addManeuvers(
    frames: AnalysisFrame[],
    input: ManeuverInput,
    dense?: { size: { width: number; height: number }; source: DenseSource },
): Promise<void> {
    const layout = layoutOf(frames, input);
    let blinks: VehicleBlink[] = [];
    if (dense) {
        try {
            blinks = await findTurnSignals(layout, dense.size, dense.source);
        } catch (err) {
            // The rest of the analysis stands without turn signals.
            console.error("turn signal pass failed", err instanceof Error ? err.message : "error");
        }
    }
    writeManeuvers(frames, layout, blinks);
}

export function writeManeuvers(frames: AnalysisFrame[], layout: RoadLayout, blinks: readonly VehicleBlink[]): void {
    const signals = new Map<string, SignalSide>();
    let count = 0;
    for (const { blink, vehicle, samples } of ownBlinks(layout, blinks)) {
        const { direction } = blink;
        const changes = direction === "hazard" ? null : predictLaneChange(layout, vehicle, direction, samples);
        const ids = blink.lamps.map(() => `ts${++count}`);
        const durationSec = Math.round((blink.end - blink.start) * 10) / 10;
        for (const s of samples) {
            if (direction !== "hazard") signals.set(`${vehicle.id}:${s.index}`, direction);
            const frame = frames[s.index]!;
            frame.turnSignals ??= [];
            const laneChange = changes?.get(s.index);
            blink.lamps.forEach((lamp, i) => {
                const signal: TurnSignal = {
                    id: ids[i]!,
                    vehicleId: vehicle.id,
                    vehicleBox: [...s.box],
                    blinkerBox: lampBox(s.box, lamp, layout),
                    direction,
                    isActive: true,
                    confidence: blink.confidence,
                    durationSec,
                    ...(laneChange ? { laneChange } : {}),
                };
                frame.turnSignals!.push(signal);
            });
        }
    }
    for (const [index, lines] of findSolidLines(layout, (id, i) => signals.get(`${id}:${i}`) ?? null)) {
        frames[index]!.solidLines = lines;
    }
}

interface Episode {
    blink: VehicleBlink;
    vehicle: VehiclePath;
    samples: VehicleSample[];
}

const middleOf = ([x, y, w, h]: AnalysisBox) => [x + w / 2, y + h / 2] as const;

/**
 * Episodes without those that show the lamp of another vehicle. Where boxes
 * overlap, one lamp appears in both crops; it belongs to the smaller vehicle.
 */
function ownBlinks(layout: RoadLayout, blinks: readonly VehicleBlink[]): Episode[] {
    const slack = layout.stepSec / 2;
    const episodes = blinks.flatMap((blink): Episode[] => {
        const vehicle = layout.vehicles.find((v) => v.id === blink.vehicleId);
        if (!vehicle) return [];
        const samples = vehicle.samples.filter((s) => s.t >= blink.start - slack && s.t <= blink.end + slack);
        return samples.length > 0 ? [{ blink, vehicle, samples }] : [];
    });
    const isBorrowed = (a: Episode, b: Episode) => {
        if (a.vehicle === b.vehicle || b.blink.start > a.blink.end + 2 || a.blink.start > b.blink.end + 2) {
            return false;
        }
        let shared = 0;
        let compared = 0;
        for (const s of a.samples) {
            const o = b.vehicle.samples.find((p) => p.index === s.index);
            if (!o || o.w >= s.w) continue;
            compared += 1;
            const [ox, oy, ow, oh] = o.box;
            const isInside = a.blink.lamps.some((lamp) => {
                const [x, y] = middleOf(lampBox(s.box, lamp, layout));
                if (x < ox || x > ox + ow || y < oy || y > oy + oh) return false;
                return b.blink.lamps.some((other) => {
                    const [bx, by] = middleOf(lampBox(o.box, other, layout));
                    return Math.abs(bx - x) < ow * 0.4 && Math.abs(by - y) < oh * 0.4;
                });
            });
            if (isInside) shared += 1;
        }
        return compared > 0 && shared >= compared / 2;
    };
    return episodes.filter((a) => !episodes.some((b) => isBorrowed(a, b)));
}

function lampBox([x, y, w, h]: AnalysisBox, lamp: Rect, layout: RoadLayout): AnalysisBox {
    const bw = Math.max(MIN_LAMP.w, lamp.w + 0.04);
    const bh = Math.max(MIN_LAMP.h, lamp.h + 0.04);
    const left = Math.min(1 - bw, Math.max(0, lamp.x + lamp.w / 2 - bw / 2));
    const top = Math.min(1 - bh, Math.max(0, lamp.y + lamp.h / 2 - bh / 2));
    const { width, height } = layout;
    return toBox((x + left * w) / width, (y + top * h) / height, (bw * w) / width, (bh * h) / height, layout);
}
