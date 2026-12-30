// Joins the sightings of one plate into the single entry the plate dialog lists.

export interface VehicleReading {
    id: string;
    number: string;
    country: string | null;
    city: string | null;
    regionName?: string | null;
    parentRegion?: string | null;
    confidence: number;
    corrected: boolean;
    restorable?: boolean;
}

export interface PlateSighting<T extends VehicleReading> {
    assetId: string;
    reading: T;
}

export interface PlateVehicle<T extends VehicleReading> {
    /** The sighting whose values the entry shows. */
    lead: PlateSighting<T>;
    /** Every sighting, in the given order. */
    sightings: PlateSighting<T>[];
}

/** Same identity the server uses when it corrects a whole vehicle. */
export function vehicleKey(reading: { number: string; country: string | null }): string {
    const upper = reading.number.toUpperCase();
    const compact = upper.replace(/[^A-Z0-9]/g, "") || upper.trim();
    return `${(reading.country ?? "").trim().toUpperCase()}\n${compact}`;
}

/** One vehicle per plate across all recordings. Vehicles keep the order of their first sighting. */
export function groupPlateVehicles<T extends VehicleReading>(
    sightings: readonly PlateSighting<T>[],
): PlateVehicle<T>[] {
    const groups = new Map<string, PlateSighting<T>[]>();
    for (const sighting of sightings) {
        const key = vehicleKey(sighting.reading);
        const group = groups.get(key);
        if (group) group.push(sighting);
        else groups.set(key, [sighting]);
    }
    return [...groups.values()].map((group) => ({ lead: group.reduce(better), sightings: group }));
}

/**
 * One sighting id for each recording besides `except`, the lead's by default.
 * The server applies a change to every sighting within a recording by itself.
 */
export function otherRecordingIds<T extends VehicleReading>(
    vehicle: PlateVehicle<T>,
    except = vehicle.lead.assetId,
): string[] {
    const ids = new Map<string, string>();
    for (const { assetId, reading } of vehicle.sightings) {
        if (assetId !== except && !ids.has(assetId)) ids.set(assetId, reading.id);
    }
    return [...ids.values()];
}

/** Region and parent region as one line, without repeating what the country already says. */
export function plateOrigin(
    region: string | null | undefined,
    parent: string | null | undefined,
    country: string,
): string {
    const name = region?.trim() ?? "";
    if (!name) return "";
    const outer = parent?.trim() ?? "";
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (same(name, country)) return "";
    return outer && !same(outer, name) && !same(outer, country) ? `${name} · ${outer}` : name;
}

function better<T extends VehicleReading>(a: PlateSighting<T>, b: PlateSighting<T>): PlateSighting<T> {
    return rank(b.reading) > rank(a.reading) ? b : a;
}

function rank(reading: VehicleReading): number {
    return (
        (reading.corrected ? 4 : 0) +
        (Number.isFinite(reading.confidence) ? reading.confidence * 2 : 0) +
        (reading.regionName ? 0.001 : 0)
    );
}
