// Which parts of the video analysis are drawn, and in which colors.

import {
    type AnalysisCategory,
    type AnalysisFrame,
    LANE_DIRECTIONS,
    type LaneDirection,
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

export type AnalysisColorKey =
    | "pedestrians"
    | "cyclists"
    | `vehicle-${VehicleType}`
    | "trafficSigns"
    | "trafficLights"
    | `lane-${LaneDirection}`;

export const ANALYSIS_COLOR_KEYS: readonly AnalysisColorKey[] = [
    "pedestrians",
    "cyclists",
    ...VEHICLE_TYPES.map((type) => `vehicle-${type}` as const),
    "trafficSigns",
    "trafficLights",
    ...LANE_DIRECTIONS.map((direction) => `lane-${direction}` as const),
];

/** Resolved CSS colors. */
export type AnalysisColors = Record<AnalysisColorKey, string>;

export interface AnalysisSettings extends Record<CategoryToggle, boolean> {
    /** The distance line to the vehicle ahead, independent of the vehicle filters. */
    showDistance: boolean;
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
        showDistance: true,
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
    for (const toggle of [...Object.values(CATEGORY_TOGGLES), "showDistance"] as const) {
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

/** The part of a frame the settings let through. */
export function visibleFrame(frame: AnalysisFrame, settings: AnalysisSettings): AnalysisFrame {
    return {
        t: frame.t,
        pedestrians: settings.showPedestrians ? frame.pedestrians : [],
        cyclists: settings.showCyclists ? frame.cyclists : [],
        vehicles: settings.showVehicles ? frame.vehicles.filter((vehicle) => settings.vehicleTypes[vehicle.type]) : [],
        trafficSigns: settings.showTrafficSigns ? frame.trafficSigns : [],
        trafficLights: settings.showTrafficLights ? frame.trafficLights : [],
        lanes: settings.showLanes ? frame.lanes : [],
        ...(settings.showLanes && frame.drivableArea ? { drivableArea: frame.drivableArea } : {}),
    };
}

function recordOf(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
