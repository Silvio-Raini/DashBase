// Which parts of the video analysis are drawn, and in which colors.

import {
    defaultMarkingSettings,
    MARKING_COLOR_KEYS,
    MARKING_TOGGLES,
    type MarkingColorKey,
    type MarkingSettings,
    visibleMarkings,
} from "./marking-settings.js";
import {
    type AnalysisCategory,
    type AnalysisFrame,
    LANE_DIRECTIONS,
    type LaneDirection,
    type TurnSignal,
    VEHICLE_TYPES,
    type VehicleType,
} from "./types.js";

export type CategoryToggle =
    | "showPedestrians"
    | "showCyclists"
    | "showVehicles"
    | "showTrafficSigns"
    | "showTrafficLights"
    | "showLanes";

export const CATEGORY_TOGGLES: Record<AnalysisCategory, CategoryToggle> = {
    pedestrians: "showPedestrians",
    cyclists: "showCyclists",
    vehicles: "showVehicles",
    trafficSigns: "showTrafficSigns",
    trafficLights: "showTrafficLights",
    lanes: "showLanes",
};

/** The three kinds of maneuver hints, each with a toggle of its own. */
export const MANEUVER_TOGGLES = {
    solidLines: "showSolidLineAlerts",
    turnSignals: "showTurnSignals",
    laneChanges: "showLaneChangePaths",
} as const;
export type ManeuverKind = keyof typeof MANEUVER_TOGGLES;
export type ManeuverToggle = (typeof MANEUVER_TOGGLES)[ManeuverKind];
export const MANEUVER_KINDS = Object.keys(MANEUVER_TOGGLES) as ManeuverKind[];

export type AnalysisColorKey =
    | "pedestrians"
    | "cyclists"
    | `vehicle-${VehicleType}`
    | "trafficSigns"
    | "trafficLights"
    | `lane-${LaneDirection}`
    | "solidLines"
    | "solidLineWarning"
    | "turnSignals"
    | "laneChanges"
    | MarkingColorKey;

export const ANALYSIS_COLOR_KEYS: readonly AnalysisColorKey[] = [
    "pedestrians",
    "cyclists",
    ...VEHICLE_TYPES.map((type) => `vehicle-${type}` as const),
    "trafficSigns",
    "trafficLights",
    ...LANE_DIRECTIONS.map((direction) => `lane-${direction}` as const),
    "solidLines",
    "solidLineWarning",
    "turnSignals",
    "laneChanges",
    ...MARKING_COLOR_KEYS,
];

/** Resolved CSS colors. */
export type AnalysisColors = Record<AnalysisColorKey, string>;

export interface AnalysisSettings extends Record<CategoryToggle | ManeuverToggle, boolean>, MarkingSettings {
    /** The distance line to the vehicle ahead, independent of the vehicle filters. */
    showDistance: boolean;
    /** Outlines of recognized plates in the player; the export never paints them. */
    showPlates: boolean;
    /** The wide road surface, independent of the lane lines and the fill of the own lane. */
    showDrivableArea: boolean;
    vehicleTypes: Record<VehicleType, boolean>;
    /** Colors the user chose instead of the defaults. */
    colors: Partial<AnalysisColors>;
}

export function defaultAnalysisSettings(): AnalysisSettings {
    return {
        showPedestrians: true,
        showCyclists: true,
        showVehicles: true,
        showTrafficSigns: true,
        showTrafficLights: true,
        showLanes: true,
        showDrivableArea: true,
        showDistance: true,
        showPlates: true,
        showSolidLineAlerts: true,
        showTurnSignals: true,
        showLaneChangePaths: true,
        ...defaultMarkingSettings(),
        vehicleTypes: Object.fromEntries(VEHICLE_TYPES.map((type) => [type, true])) as Record<VehicleType, boolean>,
        colors: {},
    };
}

export function isHexColor(value: unknown): value is string {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

/** Restores saved settings; anything missing or malformed keeps its default. */
export function readAnalysisSettings(value: unknown): AnalysisSettings {
    const settings = defaultAnalysisSettings();
    const saved = recordOf(value);
    for (const toggle of [
        ...Object.values(CATEGORY_TOGGLES),
        ...Object.values(MANEUVER_TOGGLES),
        ...Object.values(MARKING_TOGGLES),
        "showDistance",
        "showPlates",
        "showDrivableArea",
    ] as const) {
        const isOn = saved[toggle];
        if (typeof isOn === "boolean") settings[toggle] = isOn;
    }
    const types = recordOf(saved.vehicleTypes);
    for (const type of VEHICLE_TYPES) {
        const isOn = types[type];
        if (typeof isOn === "boolean") settings.vehicleTypes[type] = isOn;
    }
    const colors = recordOf(saved.colors);
    for (const key of ANALYSIS_COLOR_KEYS) {
        const color = colors[key];
        if (isHexColor(color)) settings.colors[key] = color.toLowerCase();
    }
    return settings;
}

/**
 * The part of a frame the settings let through. Turn signals stay in it while
 * either their lamps or their lane changes are shown; `shownManeuvers` tells which.
 */
export function visibleFrame(frame: AnalysisFrame, settings: AnalysisSettings): AnalysisFrame {
    const solidLines = settings.showSolidLineAlerts ? (frame.solidLines ?? []) : [];
    const turnSignals = (frame.turnSignals ?? []).flatMap((signal): TurnSignal[] => {
        if (!signal.isActive) return [];
        const { laneChange, ...lamp } = signal;
        if (laneChange && settings.showLaneChangePaths) return [signal];
        return settings.showTurnSignals ? [lamp] : [];
    });
    return {
        t: frame.t,
        pedestrians: settings.showPedestrians ? frame.pedestrians : [],
        cyclists: settings.showCyclists ? frame.cyclists : [],
        vehicles: settings.showVehicles ? frame.vehicles.filter((vehicle) => settings.vehicleTypes[vehicle.type]) : [],
        trafficSigns: settings.showTrafficSigns ? frame.trafficSigns : [],
        trafficLights: settings.showTrafficLights ? frame.trafficLights : [],
        lanes: settings.showLanes ? frame.lanes : [],
        ...(settings.showDrivableArea && frame.drivableArea ? { drivableArea: frame.drivableArea } : {}),
        ...(solidLines.length > 0 ? { solidLines } : {}),
        ...(turnSignals.length > 0 ? { turnSignals } : {}),
        ...visibleMarkings(frame, settings),
    };
}

/** How many hints of each kind `frame` holds under `settings`. */
export function shownManeuvers(frame: AnalysisFrame, settings: AnalysisSettings): Record<ManeuverKind, number> {
    const active = (frame.turnSignals ?? []).filter((signal) => signal.isActive);
    return {
        solidLines: settings.showSolidLineAlerts ? (frame.solidLines?.length ?? 0) : 0,
        turnSignals: settings.showTurnSignals ? active.length : 0,
        laneChanges: settings.showLaneChangePaths ? active.filter((signal) => signal.laneChange).length : 0,
    };
}

function recordOf(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
