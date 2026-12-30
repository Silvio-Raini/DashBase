import { collapseCaptureGroups } from "./capture-groups.js";
import { trackDistanceM } from "./gps-text.js";
import { isLibraryAsset, isPendingAsset } from "./library-entry.js";
import { rankPlatePlaces, rankRoutePlaces } from "./places/rank.js";
import type { PlateReadingRow } from "./plates/types.js";
import type { AssetRow, GpsPoint, Summary } from "./store/types.js";
import { cutOverlay, pointsForVisibleCut, storedCut, visibleDurationSec } from "./visible-cut.js";

export interface SummaryInput {
    /** Non-deleted assets of one account. */
    assets: AssetRow[];
    tracks: ReadonlyMap<string, GpsPoint[]>;
    plateReadings: readonly PlateReadingRow[];
    trips: number;
    favorites: number;
    playlists: number;
}

/**
 * Dashboard counts for one account. Capture groups, visible duration and
 * visible GPS distance follow the same rules as the library and the map.
 */
export function buildSummary(input: SummaryInput): Summary {
    const own = input.assets.filter((row) => !row.deletedAt);
    const libraryRows = own.filter((row) => isLibraryAsset(row, own));
    const library = collapseCaptureGroups(libraryRows);
    const originals = own.filter((row) => row.kind === "original");
    const uploaded = collapseCaptureGroups(
        originals.filter((row) => row.status === "processing" || row.status === "ready" || row.status === "failed"),
    );
    const pending = collapseCaptureGroups(originals.filter(isPendingAsset));
    const processing = collapseCaptureGroups(
        originals.filter((row) => row.status === "uploading" || row.status === "processing"),
    );
    const failed = collapseCaptureGroups(originals.filter((row) => row.status === "failed"));

    const knownDurations: number[] = [];
    let durationSec = 0;
    let distanceSum = 0;
    let hasDistance = false;
    let withGps = 0;
    for (const asset of library) {
        const overlay = cutOverlay(asset.overlay);
        const visible = visibleDurationSec({ durationSec: asset.durationSec, overlay });
        if (visible != null) {
            knownDurations.push(visible);
            durationSec += visible;
        }
        if (asset.hasGps) withGps += 1;
        const distance = visibleDistanceM(asset, input.tracks.get(asset.id) ?? []);
        if (distance != null) {
            hasDistance = true;
            distanceSum += distance;
        }
    }

    const recent = [...libraryRows].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8);
    return {
        videos: library.length,
        bytes: own.filter((row) => row.status !== "failed").reduce((sum, row) => sum + row.byteSize, 0),
        trips: input.trips,
        favorites: input.favorites,
        recent,
        uploaded: uploaded.length,
        pending: pending.length,
        processing: processing.length,
        failed: failed.length,
        durationSec,
        averageDurationSec: knownDurations.length > 0 ? durationSec / knownDurations.length : null,
        distanceM: hasDistance ? distanceSum : null,
        withGps,
        playlists: input.playlists,
        routePlaces: rankRoutePlaces({ assets: own, tracks: input.tracks }),
        platePlaces: rankPlatePlaces({ assets: own, readings: input.plateReadings }),
    };
}

/** Full-track `distance_m`, or the cut's points when a visible trim is stored. */
function visibleDistanceM(asset: AssetRow, points: GpsPoint[]): number | null {
    const cut = storedCut(asset.durationSec, cutOverlay(asset.overlay));
    if (cut) {
        if (points.length === 0) return null;
        return trackDistanceM(pointsForVisibleCut(points, cut));
    }
    if (asset.distanceM != null) return asset.distanceM;
    if (points.length > 0) return trackDistanceM(points);
    return null;
}
