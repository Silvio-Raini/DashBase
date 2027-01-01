// Joins stop, yield and construction lines over time and judges whether the
// ego vehicle stops at a line or drives over it.

import type { CrossLine } from "./cross-lines.js";
import type { ConstructionSighting } from "./construction-lines.js";
import type {
    AnalysisFrame,
    AnalysisPoint,
    ConstructionLine,
    StopLine,
    StopLineStatus,
    YieldLine,
    YieldLineStatus,
} from "./types.js";

interface CrossTrack {
    kind: "stop" | "yield";
    type?: CrossLine["type"];
    sightings: { index: number; line: CrossLine }[];
}

interface BuildTrack {
    sightings: { index: number; line: ConstructionSighting }[];
}

const MAX_GAP = 2;

/** Writes tracked markings onto `frames`. Coordinates scale from the working frame. */
export function addRoadMarkings(
    frames: AnalysisFrame[],
    cross: readonly (readonly CrossLine[])[],
    builds: readonly (readonly ConstructionSighting[])[],
    lanes: readonly { id: string; points: AnalysisPoint[] }[][],
    scale: { sx: number; sy: number; width: number; height: number },
    isMoving: (index: number) => boolean,
): void {
    const crosses = linkCross(cross);
    let stops = 0;
    let yields = 0;
    for (const track of crosses) {
        if (!kept(track)) continue;
        if (track.kind === "stop") {
            stops += 1;
            const id = `st${stops}`;
            const status = stopStatus(track, frames, scale, isMoving);
            for (const { index, line } of filled(track.sightings)) {
                const frame = frames[index];
                if (!frame) continue;
                const entry: StopLine = {
                    id,
                    points: pointsOf(line, scale),
                    status: status(index),
                    confidence: line.confidence,
                };
                frame.stopLines = [...(frame.stopLines ?? []), entry];
            }
        } else {
            yields += 1;
            const id = `yl${yields}`;
            const status = yieldStatus(track, frames, scale, isMoving);
            for (const { index, line } of filled(track.sightings)) {
                const frame = frames[index];
                if (!frame) continue;
                const entry: YieldLine = {
                    id,
                    type: line.type ?? "dashed",
                    points: pointsOf(line, scale),
                    status: status(index),
                    confidence: line.confidence,
                };
                const keptLines = [...(frame.yieldLines ?? []), entry]
                    .sort((a, b) => b.confidence - a.confidence || spanOf(b) - spanOf(a))
                    .slice(0, 2);
                frame.yieldLines = keptLines;
            }
        }
    }

    let built = 0;
    for (const track of linkBuilds(builds)) {
        if (track.sightings.length < 3) continue;
        built += 1;
        const followed = laneIdOf(track, lanes, scale);
        for (const { index, line } of track.sightings) {
            const frame = frames[index];
            if (!frame) continue;
            const taken = frame.constructionLines?.some((other) => other.id === followed) ?? false;
            const id = followed && !taken ? followed : `cl${built}`;
            const entry: ConstructionLine = {
                id,
                points: line.points.map(([x, y]) => scalePoint(x, y, scale)),
                confidence: line.confidence,
                hasConflictWithLegacyMarking: line.hasConflictWithLegacyMarking,
            };
            if (line.conflictZone) entry.conflictZone = line.conflictZone.map(([x, y]) => scalePoint(x, y, scale));
            frame.constructionLines = [...(frame.constructionLines ?? []), entry];
        }
    }
}

function linkCross(samples: readonly (readonly CrossLine[])[]): CrossTrack[] {
    const tracks: CrossTrack[] = [];
    samples.forEach((lines, index) => {
        const used = new Set<CrossTrack>();
        // The widest line of a frame claims the track, so a leftover fragment
        // of the same yield line does not shorten it.
        const ordered = [...lines].sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0));
        for (const line of ordered) {
            const track = tracks.find((candidate) => {
                if (used.has(candidate) || candidate.kind !== line.kind) return false;
                const last = candidate.sightings[candidate.sightings.length - 1]!;
                if (index - last.index > MAX_GAP) return false;
                return sameCross(last.line, line);
            });
            if (track) {
                track.sightings.push({ index, line });
                if (line.type) track.type = line.type;
                used.add(track);
            } else {
                const created: CrossTrack = { kind: line.kind, sightings: [{ index, line }] };
                if (line.type) created.type = line.type;
                tracks.push(created);
                used.add(created);
            }
        }
    });
    return tracks;
}

/** A marking stays only when it is seen more than once and moves down as the car approaches. */
function kept(track: CrossTrack): boolean {
    const need = track.kind === "yield" ? 3 : 2;
    if (track.sightings.length < need) return false;
    const first = track.sightings[0]!.line.y0;
    const last = track.sightings[track.sightings.length - 1]!.line.y0;
    return last - first >= 2;
}

function spanOf(line: YieldLine): number {
    const xs = line.points.map((point) => point[0]);
    return Math.max(...xs) - Math.min(...xs);
}

function sameCross(a: CrossLine, b: CrossLine): boolean {
    const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const span = Math.min(a.x1 - a.x0, b.x1 - b.x0);
    if (overlap < span * 0.25) return false;
    const dy = b.y0 - a.y0;
    // Approaching, the line moves down. A jump upward is another line.
    return dy > -18 && dy < 90;
}

function linkBuilds(samples: readonly (readonly ConstructionSighting[])[]): BuildTrack[] {
    const tracks: BuildTrack[] = [];
    samples.forEach((lines, index) => {
        for (const line of lines) {
            const mid = line.points[Math.floor(line.points.length / 2)]!;
            const track = tracks.find((candidate) => {
                const last = candidate.sightings[candidate.sightings.length - 1]!;
                if (index - last.index > MAX_GAP) return false;
                const other = last.line.points[Math.floor(last.line.points.length / 2)]!;
                return Math.abs(other[0] - mid[0]) < 80 && Math.abs(other[1] - mid[1]) < 70;
            });
            if (track) track.sightings.push({ index, line });
            else tracks.push({ sightings: [{ index, line }] });
        }
    });
    return tracks;
}

function filled<T>(sightings: readonly { index: number; line: T }[]): { index: number; line: T }[] {
    const out: { index: number; line: T }[] = [];
    for (let i = 0; i < sightings.length; i += 1) {
        const current = sightings[i]!;
        out.push(current);
        const next = sightings[i + 1];
        if (!next || next.index !== current.index + 2) continue;
        out.push({ index: current.index + 1, line: current.line });
    }
    return out;
}

function pointsOf(line: CrossLine, scale: { sx: number; sy: number; width: number; height: number }): AnalysisPoint[] {
    return [scalePoint(line.x0, line.y0, scale), scalePoint(line.x1, line.y1, scale)];
}

function scalePoint(
    x: number,
    y: number,
    scale: { sx: number; sy: number; width: number; height: number },
): AnalysisPoint {
    return [
        Math.round(Math.min(scale.width, Math.max(0, x * scale.sx))),
        Math.round(Math.min(scale.height, Math.max(0, y * scale.sy))),
    ];
}

function stopStatus(
    track: CrossTrack,
    frames: readonly AnalysisFrame[],
    scale: { sy: number; height: number },
    isMoving: (index: number) => boolean,
): (index: number) => StopLineStatus {
    const last = track.sightings[track.sightings.length - 1]!;
    // Still visible means the car has not driven over it. The line counts as crossed
    // only after it leaves the bottom of the picture.
    const leftBehind = last.index <= frames.length - 3 && last.line.y0 * scale.sy > scale.height * 0.94;
    const crossedAt = leftBehind ? last.index : -1;
    const stopped = track.sightings.some(
        ({ index, line }) => !isMoving(index) && line.y0 * scale.sy > scale.height * 0.5,
    );
    const forbidden = track.sightings.some(({ index }) => forbidsCrossing(frames[index]));
    return (index) => {
        if (crossedAt >= 0 && index >= crossedAt - 1) {
            if (forbidden && !stopped) return "violation";
            return "crossed";
        }
        if (stopped && !isMoving(index)) return "stopped";
        return "clear";
    };
}

function yieldStatus(
    track: CrossTrack,
    frames: readonly AnalysisFrame[],
    scale: { sy: number; height: number },
    isMoving: (index: number) => boolean,
): (index: number) => YieldLineStatus {
    const last = track.sightings[track.sightings.length - 1]!;
    const crossed =
        last.index <= frames.length - 3 && last.line.y0 * scale.sy > scale.height * 0.94 && isMoving(last.index);
    const warned = track.sightings.some(({ index, line }) => trafficBeyond(frames[index], line, scale));
    return (index) => {
        const sight = track.sightings.find((s) => s.index === index) ?? last;
        if (crossed && index >= last.index - 1 && warned) return "violation";
        if (trafficBeyond(frames[index], sight.line, scale)) return "warning";
        return "clear";
    };
}

function forbidsCrossing(frame: AnalysisFrame | undefined): boolean {
    if (!frame) return false;
    if (frame.trafficLights.some((light) => light.state === "red")) return true;
    return frame.trafficSigns.some((sign) => sign.label === "stop");
}

/** A vehicle beyond the line, higher in the picture, has the right of way nearby. */
function trafficBeyond(
    frame: AnalysisFrame | undefined,
    line: CrossLine,
    scale: { sy: number; height: number },
): boolean {
    if (!frame) return false;
    const y = line.y0 * scale.sy;
    const ahead = (box: readonly [number, number, number, number]) => {
        const bottom = box[1] + box[3];
        return bottom < y && y - bottom < scale.height * 0.28;
    };
    return (
        frame.vehicles.some((vehicle) => ahead(vehicle.box)) || frame.pedestrians.some((person) => ahead(person.box))
    );
}

function laneIdOf(
    track: BuildTrack,
    lanes: readonly { id: string; points: AnalysisPoint[] }[][],
    scale: { sx: number; sy: number },
): string | null {
    const votes = new Map<string, number>();
    for (const { index, line } of track.sightings) {
        const mid = line.points[0];
        if (!mid) continue;
        const mx = mid[0] * scale.sx;
        const my = mid[1] * scale.sy;
        for (const lane of lanes[index] ?? []) {
            if (lane.points.some(([x, y]) => Math.hypot(x - mx, y - my) < 48)) {
                votes.set(lane.id, (votes.get(lane.id) ?? 0) + 1);
            }
        }
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    return best && best[1] >= 2 ? best[0] : null;
}
