import type { Hono } from "hono";
import { type CaptureGroup, captureGroups, leadOf } from "../capture-groups.js";
import type { Deps } from "../deps.js";
import { jsonError, readBody, stringField } from "../http.js";
import {
    groupPlates,
    groupVehicles,
    parsePlateKey,
    plateKey,
    presentReading,
    requestRegionLanguage,
} from "../plates/catalog.js";
import { localizeOrigin, pickRegion } from "../plates/details.js";
import { compactPlateText } from "../plates/format.js";
import { defaultManualPlateBox, defaultManualPlateSpan } from "../plates/manual.js";
import { correctVehicleRow, vehicleKey } from "../plates/rows.js";
import type { ManualPlateReading, PlateCorrection, PlateReadingRow } from "../plates/types.js";
import type { AssetRow } from "../store/types.js";
import { presentAsset } from "./library.js";

export function registerPlates(app: Hono, deps: Deps): void {
    app.get("/api/plates", async (c) => {
        const { readings, captures } = await approvedReadings(deps, userId(c));
        const language = requestRegionLanguage(c.req);
        const plates = groupPlates(readings, (id) => captures.get(id)?.key ?? id);
        return c.json({ plates: plates.map((plate) => localizeOrigin(plate, language)) });
    });

    app.get("/api/plates/:key/assets", async (c) => {
        const parsed = parsePlateKey(c.req.param("key"));
        if (!parsed) return jsonError(c, 404, "not_found");
        const { readings, captures } = await approvedReadings(
            deps,
            userId(c),
            (row) => compactPlateText(row.number) === parsed.compact && (row.country ?? null) === parsed.country,
        );
        if (readings.length === 0) return jsonError(c, 404, "not_found");
        const language = requestRegionLanguage(c.req);
        const assets = [...new Set(captures.values())].map((capture) => {
            const seen = capture.members.filter((member) => readings.some((row) => row.assetId === member.id));
            const ids = new Set(seen.map((member) => member.id));
            return {
                ...presentAsset(leadOf({ ...capture, members: seen })),
                readings: readings.filter((row) => ids.has(row.assetId)).map((row) => presentReading(row, language)),
            };
        });
        const group = groupPlates(readings, (id) => captures.get(id)?.key ?? id)[0];
        return c.json({ plate: group && localizeOrigin(group, language), assets });
    });

    app.get("/api/assets/:id/plates", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const readings = await deps.store.listPlateReadings(userId(c), asset.id);
        const language = requestRegionLanguage(c.req);
        return c.json({
            width: asset.width,
            height: asset.height,
            readings: readings.map((row) => presentReading(row, language)),
            plates: groupVehicles(readings, language),
        });
    });

    app.post("/api/assets/:id/plates", async (c) => {
        const owner = userId(c);
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const body = await readBody(c);
        const existing = await deps.store.listPlateReadings(owner, asset.id);
        const reading = manualFrom(body, asset, existing.length);
        if (!reading) return jsonError(c, 400, "invalid_plate");
        const created = await deps.store.insertManualPlateReading(owner, asset.id, reading, deps.now().toISOString());
        if (!created) return jsonError(c, 404, "not_found");
        return c.json({
            reading: presentReading(created, requestRegionLanguage(c.req)),
            key: plateKey(created.country, created.number),
        });
    });

    app.patch("/api/assets/:id/plates/:readingId", async (c) => {
        const owner = userId(c);
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const body = await readBody(c);
        const patch = correctionFrom(body);
        const alsoIds = alsoReadingIds(body.alsoReadingIds);
        if (!patch || !alsoIds) return jsonError(c, 400, "invalid_plate");
        const readingId = c.req.param("readingId");
        const spread =
            alsoIds.length > 0 ? await sameVehicleElsewhere(deps, owner, asset.id, readingId, alsoIds) : null;
        if (alsoIds.length > 0 && !spread) return jsonError(c, 404, "not_found");
        const at = deps.now().toISOString();
        let correction = patch;
        if (spread && patch.corrected !== false) {
            // Every recording takes the same finished result.
            const { number, country, city, ...rest } = correctVehicleRow(spread.row, spread.sightings, patch, at);
            correction = { shared: { number, country, city, ...pickRegion(rest) } };
        }
        const updated = await deps.store.correctPlateReading(owner, readingId, correction, at);
        if (!updated || updated.assetId !== asset.id) return jsonError(c, 404, "not_found");
        for (const id of spread?.others ?? []) await deps.store.correctPlateReading(owner, id, correction, at);
        return c.json({
            reading: presentReading(updated, requestRegionLanguage(c.req)),
            key: plateKey(updated.country, updated.number),
        });
    });

    // Other recordings' sightings come in the query: some proxies drop a DELETE body.
    app.delete("/api/assets/:id/plates/:readingId", async (c) => {
        const owner = userId(c);
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const alsoIds = alsoReadingIds(c.req.queries("alsoReadingIds"));
        if (!alsoIds) return jsonError(c, 400, "invalid_plate");
        const readingId = c.req.param("readingId");
        const targets = [{ assetId: asset.id, readingId }];
        if (alsoIds.length > 0) {
            const spread = await sameVehicleElsewhere(deps, owner, asset.id, readingId, alsoIds);
            if (!spread) return jsonError(c, 404, "not_found");
            for (const id of spread.others) {
                const other = spread.sightings.find((row) => row.id === id);
                if (other) targets.push({ assetId: other.assetId, readingId: id });
            }
        }
        const at = deps.now().toISOString();
        const deleted: string[] = [];
        for (const target of targets) {
            const ids = await deps.store.deletePlateReading(owner, target.assetId, target.readingId, at);
            if (ids.length === 0 && target.readingId === readingId) return jsonError(c, 404, "not_found");
            deleted.push(...ids);
        }
        return c.json({ deleted });
    });
}

/**
 * Readings of approved recordings and the capture of each of those recordings,
 * in the readings' order. The filter applies on read, so readings of pending
 * recordings stay stored and follow a later change of the review status.
 * Each camera counts by its own status: a capture can be approved in part.
 */
async function approvedReadings(
    deps: Deps,
    owner: string,
    matches: (row: PlateReadingRow) => boolean = () => true,
): Promise<{ readings: PlateReadingRow[]; captures: Map<string, CaptureGroup> }> {
    const stored = (await deps.store.listOwnerPlateReadings(owner)).filter(matches);
    const captures = new Map<string, CaptureGroup>();
    const ids = [...new Set(stored.map((row) => row.assetId))];
    if (ids.length === 0) return { readings: [], captures };
    const originals = await deps.store.listOriginalVideos(owner);
    const known = new Set(originals.map((row) => row.id));
    const rows: AssetRow[] = [...originals];
    for (const id of ids) {
        if (known.has(id)) continue;
        const asset = await deps.store.getAsset(owner, id);
        if (asset) rows.push(asset);
    }
    const byAsset = new Map<string, CaptureGroup>();
    for (const group of captureGroups(rows)) for (const member of group.members) byAsset.set(member.id, group);
    const approved = new Set(rows.filter((row) => row.reviewStatus === "approved").map((row) => row.id));
    for (const id of ids) {
        const group = byAsset.get(id);
        if (group && approved.has(id)) captures.set(id, group);
    }
    return { readings: stored.filter((row) => captures.has(row.assetId)), captures };
}

const MAX_ALSO_READINGS = 200;

function alsoReadingIds(value: unknown): string[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_ALSO_READINGS) return null;
    return value.every((id): id is string => typeof id === "string" && id.length > 0) ? value : null;
}

/**
 * One reading per other recording of the same vehicle, for a change that
 * spans the cameras and files open together. Null when an id does not fit.
 */
async function sameVehicleElsewhere(
    deps: Deps,
    owner: string,
    assetId: string,
    readingId: string,
    ids: readonly string[],
): Promise<{ row: PlateReadingRow; sightings: PlateReadingRow[]; others: string[] } | null> {
    const rows = new Map((await deps.store.listOwnerPlateReadings(owner)).map((row) => [row.id, row]));
    const row = rows.get(readingId);
    if (!row || row.assetId !== assetId) return null;
    const byAsset = new Map<string, string>();
    for (const id of ids) {
        const other = rows.get(id);
        if (!other || vehicleKey(other) !== vehicleKey(row)) return null;
        if (other.assetId !== assetId && !byAsset.has(other.assetId)) byAsset.set(other.assetId, id);
    }
    const sightings = [...rows.values()].filter((other) => other.assetId === assetId || byAsset.has(other.assetId));
    return { row, sightings, others: [...byAsset.values()] };
}

function userId(c: { get: (key: "userId") => string }): string {
    return c.get("userId");
}

/** Ignores a client-supplied `confidence`: the store owns it. */
function correctionFrom(body: Record<string, unknown>): PlateCorrection | null {
    const patch: PlateCorrection = {};
    if (body.corrected === false) {
        patch.corrected = false;
        return patch;
    }
    if ("number" in body) {
        const number = stringField(body, "number");
        if (!number) return null;
        patch.number = number;
    }
    if ("country" in body) patch.country = optionalText(body.country);
    if ("city" in body) patch.city = optionalText(body.city);
    if (patch.number === undefined && patch.country === undefined && patch.city === undefined) return null;
    return patch;
}

function optionalText(value: unknown): string | null {
    if (value == null) return null;
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function manualFrom(
    body: Record<string, unknown>,
    asset: { width: number | null; height: number | null; durationSec: number | null },
    existingCount: number,
): ManualPlateReading | null {
    const number = stringField(body, "number");
    if (!number || !compactPlateText(number)) return null;
    const span = defaultManualPlateSpan(asset.durationSec, optionalNumber(body.startSec), optionalNumber(body.endSec));
    const box = boxFrom(body.box) ?? defaultManualPlateBox(asset.width, asset.height, existingCount);
    return {
        number,
        country: optionalCountry(body.country),
        city: optionalText(body.city),
        startSec: span.startSec,
        endSec: span.endSec,
        boxX: box.boxX,
        boxY: box.boxY,
        boxW: box.boxW,
        boxH: box.boxH,
    };
}

function optionalCountry(value: unknown): string | null {
    const text = optionalText(value);
    return text ? text.toUpperCase() : null;
}

function optionalNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function boxFrom(value: unknown): { boxX: number; boxY: number; boxW: number; boxH: number } | null {
    if (!value || typeof value !== "object") return null;
    const box = value as Record<string, unknown>;
    const x = optionalNumber(box.x);
    const y = optionalNumber(box.y);
    const w = optionalNumber(box.w);
    const h = optionalNumber(box.h);
    if (x == null || y == null || w == null || h == null || w <= 0 || h <= 0) return null;
    return { boxX: x, boxY: y, boxW: w, boxH: h };
}
