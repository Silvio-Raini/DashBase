// Finds solid lines that separate lanes and judges whether a vehicle nears or
// crosses one.

import { medianOf } from "../following-distance/plate-scale.js";
import { slopeOf } from "./lane-tracks.js";
import {
    footprint,
    isInside,
    lineX,
    metersAt,
    type RoadLayout,
    type RoadLine,
    TYPICAL_LANE_M,
    toBox,
    vanishAt,
    type VehiclePath,
    type VehicleSample,
} from "./road-layout.js";
import type { AnalysisBox, SignalSide, SolidLine, SolidLineStatus } from "./types.js";

/** Plausible widths of a lane beside a line, in meters. */
const MIN_LANE_M = 2.2;
const MAX_LANE_M = 5.5;
/** Share of a line's samples that must show a lane beyond it. */
const MIN_DIVIDER_SHARE = 0.4;
const MIN_LINE_SEC = 1.5;
/** Seconds of moving traffic beyond a line that prove a lane there. */
const MIN_TRAFFIC_SEC = 1.5;
/** Vehicles narrower than this share of the frame are too far to judge. */
const MIN_VEHICLE = 0.04;
const MIN_END_VIEW = 0.55;
/** How far past its ends a line is continued, in shares of its length. */
const REACH_UP = 0.35;
const REACH_DOWN = 0.2;
/** A vehicle is judged only beside the visible line, or just past an end it hides. */
const REACH_BESIDE = 0.03;
const REACH_HIDDEN = 0.1;
/** Vehicles that grow or shrink faster than this, in 1/s, pass too quickly to read their drift. */
const MAX_DRIFT_GROWTH = 0.4;
/**
 * Offsets are measured from the line to the middle of the vehicle, in
 * vehicle widths. Below CROSSING at least a fifth of the vehicle is over the line.
 */
const CROSSING = 0.3;
/** A vehicle this close touches the line. */
const TOUCHING = 0.5;
const NEAR = 0.8;
/** Lateral speed toward the line, in vehicle widths per second. */
const APPROACH_SPEED = 0.15;
/** Seconds ahead in which an approach must reach the line to count. */
const LOOKAHEAD_SEC = 2;
/** A turn signal toward the line counts from this far. */
const SIGNAL_REACH = 1.6;
const TREND_SEC = 1.5;
const MIN_EVENT_SEC = 0.5;
/** Seconds an event is held around its samples, so the display does not flicker. */
const HOLD_SEC = 0.5;
/** The own car's middle within this share of a lane width of the line crosses it. */
const EGO_CROSSING = 0.22;
const EGO_NEAR = 0.33;

/** Whether a vehicle signals toward `side` at frame `index`. */
export type SignalLookup = (vehicleId: string, index: number) => SignalSide | null;

interface Offset {
    index: number;
    t: number;
    /** Positive right of the line. */
    d: number;
    sample: VehicleSample;
    foot: { x: number; w: number };
}

interface LineEvent {
    status: Exclude<SolidLineStatus, "normal">;
    box?: AnalysisBox;
    weight: number;
}

/** The solid lines between lanes per frame index. */
export function findSolidLines(layout: RoadLayout, signalOf: SignalLookup = () => null): Map<number, SolidLine[]> {
    const out = new Map<number, SolidLine[]>();
    if (!layout.vanish) return out;
    for (const id of dividers(layout)) {
        const events = new Map<number, LineEvent>();
        const note = (index: number, event: LineEvent) => {
            const known = events.get(index);
            if (!known || event.weight > known.weight) events.set(index, event);
        };
        for (const vehicle of layout.vehicles) {
            if (vehicle.type === "motorcycle") continue;
            judge(offsetsOf(layout, id, vehicle), layout, id, (i) => signalOf(vehicle.id, i), note);
        }
        judgeEgo(layout, id, note);
        layout.frames.forEach((frame, index) => {
            const line = frame.lines.find((l) => l.id === id);
            if (line?.style !== "solid") return;
            const event = events.get(index);
            const list = out.get(index) ?? [];
            list.push({
                id,
                points: line.source,
                status: event?.status ?? "normal",
                ...(event?.box ? { crossingBox: event.box } : {}),
            });
            out.set(index, list);
        });
    }
    return out;
}

/**
 * Solid lines with a lane on both sides. A line at the edge of the road is
 * solid too, but forbids no overtaking. Drivable surface beyond it proves
 * nothing, since hard shoulders look the same; a further line or traffic does.
 */
function dividers(layout: RoadLayout): string[] {
    const traffic = new Map<number, { v: VehiclePath; s: VehicleSample }[]>();
    for (const v of layout.vehicles) {
        if (!v.direction) continue;
        for (const s of v.samples) {
            const list = traffic.get(s.index) ?? [];
            list.push({ v, s });
            traffic.set(s.index, list);
        }
    }
    const votes = new Map<string, { seen: number; yes: number; driven: number; isDeclared: boolean }>();
    layout.frames.forEach((frame, index) => {
        const [center, horizon] = vanishAt(layout, index);
        frame.lines.forEach((line, k) => {
            if (line.style !== "solid") return;
            const vote = votes.get(line.id) ?? { seen: 0, yes: 0, driven: 0, isDeclared: false };
            votes.set(line.id, vote);
            vote.seen += 1;
            if (line.isDivider) vote.isDeclared = true;
            const row = (line.top + line.bottom) / 2;
            const x = lineX(line, row);
            const side = x < center ? -1 : 1;
            const meters = metersAt(layout, index, row);
            // The nearest line far enough out to bound a lane; closer ones double this line.
            let outer: RoadLine | undefined;
            for (let j = k + side; j >= 0 && j < frame.lines.length; j += side) {
                const between = (lineX(frame.lines[j]!, row) - x) * side * meters;
                if (between < MIN_LANE_M) continue;
                if (between <= MAX_LANE_M) outer = frame.lines[j];
                break;
            }
            if (outer) vote.yes += 1;
            for (const { v, s } of traffic.get(index) ?? []) {
                // Only vehicles in the lane right beside the line count.
                if (s.w < MIN_VEHICLE || !isInside(s)) continue;
                if (s.bottom < Math.max(horizon + 0.03, line.top - (line.bottom - line.top) * REACH_UP)) continue;
                const foot = footprint(s, v.type, center);
                const gap = ((foot.x - lineX(line, s.bottom)) * side) / foot.w;
                if (gap > 0.5 && gap < 1.6) {
                    vote.driven += 1;
                    break;
                }
            }
        });
    });
    return [...votes]
        .filter(([, v]) => v.seen * layout.stepSec >= MIN_LINE_SEC)
        .filter(
            ([, v]) =>
                v.isDeclared || v.yes >= v.seen * MIN_DIVIDER_SHARE || v.driven * layout.stepSec >= MIN_TRAFFIC_SEC,
        )
        .map(([id]) => id);
}

function offsetsOf(layout: RoadLayout, id: string, vehicle: VehiclePath): Offset[] {
    const out: Offset[] = [];
    for (const s of vehicle.samples) {
        const [center, horizon] = vanishAt(layout, s.index);
        if (s.w < MIN_VEHICLE || s.isCrowded || !isInside(s) || s.h / s.w < MIN_END_VIEW || s.bottom < horizon + 0.03)
            continue;
        const line = layout.frames[s.index]!.lines.find((l) => l.id === id);
        if (line?.style !== "solid") continue;
        const span = line.bottom - line.top;
        const farX = line.points[line.points.length - 1]![0];
        const hidesEnd = Math.abs(farX - s.x) < s.w * 0.6;
        const reach = hidesEnd ? REACH_HIDDEN : REACH_BESIDE;
        if (s.bottom < line.top - span * reach || s.bottom > line.bottom + span * REACH_DOWN) continue;
        const foot = footprint(s, vehicle.type, center);
        out.push({ index: s.index, t: s.t, d: (foot.x - lineX(line, s.bottom)) / foot.w, sample: s, foot });
    }
    // Single odd boxes would read as crossings.
    return out.map((o, i) => {
        const around = out.slice(Math.max(0, i - 1), i + 2).filter((p) => Math.abs(p.t - o.t) <= 1.01);
        return around.length === 3 ? { ...o, d: medianOf(around.map((p) => p.d)) } : o;
    });
}

function judge(
    offsets: readonly Offset[],
    layout: RoadLayout,
    id: string,
    signalAt: (index: number) => SignalSide | null,
    note: (index: number, event: LineEvent) => void,
): void {
    const states = offsets.map((o, i): SolidLineStatus => {
        const gap = Math.abs(o.d);
        if (gap > SIGNAL_REACH) return "normal";
        if (gap < CROSSING) return "violation";
        const around = offsets.filter((p) => Math.abs(p.t - o.t) <= TREND_SEC);
        const side = Math.sign(o.d) || 1;
        let speed = 0;
        if (around.length >= 4) {
            const times = around.map((p) => p.t);
            const growth = slopeOf(
                times,
                around.map((p) => Math.log(p.sample.w * p.sample.h) / 2),
            );
            // Positive toward the line.
            if (Math.abs(growth) < MAX_DRIFT_GROWTH)
                speed =
                    -side *
                    slopeOf(
                        times,
                        around.map((p) => p.d),
                    );
        }
        // Passing from one side to the other between two samples.
        if (hasPassed(offsets, i)) return "violation";
        if (gap < TOUCHING && speed > APPROACH_SPEED * 0.5) return "warning";
        if (gap < NEAR && speed > APPROACH_SPEED && (gap - CROSSING) / speed < LOOKAHEAD_SEC) return "warning";
        const signal = signalAt(o.index);
        if (signal === (side > 0 ? "left" : "right") && speed > -APPROACH_SPEED) return "warning";
        return "normal";
    });
    const hold = Math.max(1, Math.round(HOLD_SEC / layout.stepSec));
    const needed = Math.max(2, Math.round(MIN_EVENT_SEC / layout.stepSec) + 1);
    for (const status of ["warning", "violation"] as const) {
        const isOn = (i: number) => (status === "warning" ? states[i] !== "normal" : states[i] === "violation");
        for (let i = 0; i < offsets.length; i += 1) {
            if (!isOn(i)) continue;
            let end = i;
            while (end + 1 < offsets.length && isOn(end + 1) && offsets[end + 1]!.t - offsets[end]!.t <= 1.01) end += 1;
            const first = offsets[i]!;
            const last = offsets[end]!;
            const hasCrossed = hasPassed(offsets, i);
            if (end - i + 1 >= needed || (status === "violation" && hasCrossed)) {
                for (let k = first.index - hold; k <= last.index + hold; k += 1) {
                    const line = layout.frames[k]?.lines.find((l) => l.id === id);
                    if (!line) continue;
                    if (status === "warning") {
                        note(k, { status, weight: 1 });
                        continue;
                    }
                    const o = offsets
                        .slice(i, end + 1)
                        .reduce((a, b) => (Math.abs(b.index - k) < Math.abs(a.index - k) ? b : a));
                    note(k, { status, weight: 2 + o.foot.w, box: crossingBox(layout, line, o) });
                }
            }
            i = end;
        }
    }
}

/** Whether the vehicle went from one side of the line to the other and stayed there. */
function hasPassed(offsets: readonly Offset[], i: number): boolean {
    const [before, prev, o, next] = [offsets[i - 2], offsets[i - 1], offsets[i]!, offsets[i + 1]];
    if (!before || !prev || !next || o.t - prev.t > 1.01 || prev.d * o.d >= 0) return false;
    if (Math.abs(prev.d) >= NEAR || Math.abs(o.d) >= NEAR) return false;
    return before.d * prev.d > 0 && next.d * o.d > 0 && Math.abs(before.d) > Math.abs(prev.d);
}

/** The stretch of road around the wheels where the vehicle stands over the line. */
function crossingBox(layout: RoadLayout, line: RoadLine, o: Offset): AnalysisBox {
    const aspect = layout.width / layout.height;
    const w = o.foot.w * 1.1;
    const h = w * aspect * 0.45;
    const y = o.sample.bottom;
    const x = (lineX(line, y) + o.foot.x) / 2;
    return toBox(x - w / 2, y - h * 0.6, w, h, layout);
}

/** The own car crossing the line, seen as the line passing under the middle of the picture. */
function judgeEgo(layout: RoadLayout, id: string, note: (index: number, event: LineEvent) => void): void {
    // The camera's own heading holds for the whole recording.
    const center = layout.vanish![0];
    const seen: { index: number; t: number; d: number; y: number }[] = [];
    layout.frames.forEach((frame, index) => {
        const line = frame.lines.find((l) => l.id === id);
        if (line?.style !== "solid" || !layout.isMoving(index)) return;
        const y = Math.max(line.bottom, vanishAt(layout, index)[1] + 0.15);
        const lane = TYPICAL_LANE_M / metersAt(layout, index, y);
        seen.push({ index, t: frame.t, d: (center - lineX(line, y)) / lane, y });
    });
    const hold = Math.max(1, Math.round(HOLD_SEC / layout.stepSec));
    seen.forEach((o, i) => {
        const around = seen.filter((p) => Math.abs(p.t - o.t) <= TREND_SEC);
        if (around.length < 4) return;
        const speed = slopeOf(
            around.map((p) => p.t),
            around.map((p) => p.d),
        );
        const gap = Math.abs(o.d);
        const prev = seen[i - 1];
        const next = seen[i + 1];
        // A camera mounted off center sits near a line without crossing it.
        const isPassing = Math.abs(speed) > 0.1;
        if (!isPassing) return;
        if (gap < EGO_CROSSING && ((prev && Math.abs(prev.d) < EGO_NEAR) || (next && Math.abs(next.d) < EGO_NEAR))) {
            for (let k = o.index - hold; k <= o.index + hold; k += 1) {
                const line = layout.frames[k]?.lines.find((l) => l.id === id);
                if (!line) continue;
                const w = (TYPICAL_LANE_M / metersAt(layout, k, line.bottom)) * 0.6;
                const h = w * (layout.width / layout.height) * 0.4;
                const x = lineX(line, line.bottom);
                note(k, { status: "violation", weight: 3, box: toBox(x - w / 2, line.bottom - h * 0.7, w, h, layout) });
            }
        } else if (gap < EGO_NEAR && -Math.sign(o.d) * speed > 0.1) {
            for (let k = o.index - hold; k <= o.index + hold; k += 1) note(k, { status: "warning", weight: 1 });
        }
    });
}
