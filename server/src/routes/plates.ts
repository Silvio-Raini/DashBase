import type { Hono } from "hono";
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
import { localizeOrigin } from "../plates/details.js";
import { compactPlateText } from "../plates/format.js";
import { defaultManualPlateBox, defaultManualPlateSpan } from "../plates/manual.js";
import type { ManualPlateReading, PlateCorrection } from "../plates/types.js";
import { presentAsset } from "./library.js";

export function registerPlates(app: Hono, deps: Deps): void {
    app.get("/api/plates", async (c) => {
        const readings = await deps.store.listOwnerPlateReadings(userId(c));
        const language = requestRegionLanguage(c.req);
        return c.json({ plates: groupPlates(readings).map((plate) => localizeOrigin(plate, language)) });
    });

    app.get("/api/plates/:key/assets", async (c) => {
        const parsed = parsePlateKey(c.req.param("key"));
        if (!parsed) return jsonError(c, 404, "not_found");
        const owner = userId(c);
        const readings = (await deps.store.listOwnerPlateReadings(owner)).filter(
            (row) => compactPlateText(row.number) === parsed.compact && (row.country ?? null) === parsed.country,
        );
        if (readings.length === 0) return jsonError(c, 404, "not_found");
        const language = requestRegionLanguage(c.req);
        const assets = [];
        for (const assetId of [...new Set(readings.map((row) => row.assetId))]) {
            const asset = await deps.store.getAsset(owner, assetId);
            if (!asset) continue;
            assets.push({
                ...presentAsset(asset),
                readings: readings.filter((row) => row.assetId === assetId).map((row) => presentReading(row, language)),
            });
        }
        const group = groupPlates(readings)[0];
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
        if (!patch) return jsonError(c, 400, "invalid_plate");
        const updated = await deps.store.correctPlateReading(
            owner,
            c.req.param("readingId"),
            patch,
            deps.now().toISOString(),
        );
        if (!updated || updated.assetId !== asset.id) return jsonError(c, 404, "not_found");
        return c.json({
            reading: presentReading(updated, requestRegionLanguage(c.req)),
            key: plateKey(updated.country, updated.number),
        });
    });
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
