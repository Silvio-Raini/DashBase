import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import { hashPassword, hashToken, randomToken, signShareGrant, verifyPassword, verifyShareGrant } from "../crypto.js";
import type { Deps } from "../deps.js";
import { jsonError, shareCookie } from "../http.js";
import { presentPlaybackPlates, requestRegionLanguage } from "../plates/catalog.js";
import type { AssetRow, ShareRow } from "../store/types.js";
import { streamStored } from "../stream-response.js";

export function registerPublicShares(app: Hono, deps: Deps): void {
    app.get("/api/public/shares/:token", async (c) => {
        const share = await liveShare(deps, c.req.param("token"));
        if (!share) return jsonError(c, 404, "not_found");
        if (share.passwordHash && !grantOk(c, deps, share)) {
            return c.json({ passwordRequired: true });
        }
        return c.json({ share: await publicView(deps, share) });
    });

    app.post("/api/public/shares/:token/unlock", async (c) => {
        const share = await liveShare(deps, c.req.param("token"));
        if (!share) return jsonError(c, 404, "not_found");
        if (!share.passwordHash) return c.json({ ok: true });
        const password = stringField(await readBody(c), "password");
        if (!(await verifyPassword(password, share.passwordHash))) return jsonError(c, 401, "invalid_credentials");
        const exp = deps.now().getTime() + 4 * 60 * 60 * 1000;
        c.header("Set-Cookie", shareCookie(signShareGrant(deps.env.cookieSecret, share.tokenHash, exp), deps.env));
        return c.json({ ok: true });
    });

    app.get("/api/public/shares/:token/assets/:assetId/plates", async (c) => {
        const share = await liveShare(deps, c.req.param("token"));
        if (!share) return jsonError(c, 404, "not_found");
        if (share.passwordHash && !grantOk(c, deps, share)) return jsonError(c, 401, "password_required");
        const asset = await sharedAsset(deps, share, c.req.param("assetId"));
        if (!asset) return jsonError(c, 404, "not_found");
        if (asset.status !== "ready") return jsonError(c, 404, "not_found");
        const readings = await deps.store.listPlateReadings(asset.userId, asset.id);
        return c.json(presentPlaybackPlates(asset, readings, requestRegionLanguage(c.req)));
    });

    app.get("/api/public/shares/:token/assets/:assetId", async (c) => streamShared(c, deps));
}

export function registerOwnerShares(app: Hono, deps: Deps): void {
    app.post("/api/shares", async (c) => {
        const body = await readBody(c);
        const assetId = stringOrNull(body.assetId);
        const tripId = stringOrNull(body.tripId);
        if ((!assetId && !tripId) || (assetId && tripId)) return jsonError(c, 400, "invalid_share");
        const owner = c.get("userId");
        if (assetId && !(await deps.store.getAsset(owner, assetId))) return jsonError(c, 404, "not_found");
        if (tripId && !(await deps.store.getTrip(owner, tripId))) return jsonError(c, 404, "not_found");
        const password = stringField(body, "password");
        if (password && password.length < 4) return jsonError(c, 400, "weak_password");
        const token = randomToken();
        const now = deps.now().toISOString();
        const row: ShareRow = {
            id: randomUUID(),
            userId: owner,
            assetId,
            tripId,
            tokenHash: hashToken(token),
            passwordHash: password ? await hashPassword(password) : null,
            expiresAt: stringField(body, "expiresAt") || null,
            revokedAt: null,
            allowDownload: body.allowDownload === true,
            createdAt: now,
        };
        await deps.store.insertShare(row);
        return c.json({
            share: presentShare(row),
            token,
            url: `${deps.env.publicOrigin}/s/${encodeURIComponent(token)}`,
        });
    });

    app.get("/api/shares", async (c) => {
        const rows = await deps.store.listShares(c.get("userId"));
        return c.json({ shares: rows.map(presentShare) });
    });

    app.delete("/api/shares/:id", async (c) => {
        const ok = await deps.store.revokeShare(c.get("userId"), c.req.param("id"), deps.now().toISOString());
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });
}

async function streamShared(c: Context, deps: Deps): Promise<Response> {
    const share = await liveShare(deps, c.req.param("token") ?? "");
    if (!share) return jsonError(c, 404, "not_found");
    if (share.passwordHash && !grantOk(c, deps, share)) return jsonError(c, 401, "password_required");
    const asset = await sharedAsset(deps, share, c.req.param("assetId") ?? "");
    if (!asset) return jsonError(c, 404, "not_found");
    if (asset.status !== "ready") return jsonError(c, 404, "not_found");
    return streamStored(c, deps, asset, {
        download: share.allowDownload && c.req.query("download") === "1",
        playback: true,
    });
}

async function liveShare(deps: Deps, token: string): Promise<ShareRow | null> {
    const share = await deps.store.findShareByHash(hashToken(token));
    if (!share || share.revokedAt) return null;
    if (share.expiresAt && share.expiresAt <= deps.now().toISOString()) return null;
    return share;
}

function grantOk(c: Context, deps: Deps, share: ShareRow): boolean {
    const header = c.req.header("cookie") ?? "";
    const match = header
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith("dashbase_share="));
    if (!match) return false;
    const value = decodeURIComponent(match.slice("dashbase_share=".length));
    return verifyShareGrant(deps.env.cookieSecret, value, share.tokenHash, deps.now().getTime());
}

async function publicView(deps: Deps, share: ShareRow) {
    const assets = await assetsForShare(deps, share);
    return {
        allowDownload: share.allowDownload,
        expiresAt: share.expiresAt,
        assets: assets.map((asset) => ({
            id: asset.id,
            filename: asset.filename,
            contentType: asset.contentType,
            byteSize: asset.byteSize,
            durationSec: asset.durationSec,
            trimStartSec: trimBound(asset, "trimStartSec"),
            trimEndSec: trimBound(asset, "trimEndSec"),
            hasPoster: Boolean(asset.posterStorageKey),
        })),
    };
}

async function assetsForShare(deps: Deps, share: ShareRow): Promise<AssetRow[]> {
    if (share.assetId) {
        const asset = await deps.store.getAsset(share.userId, share.assetId);
        return asset ? [asset] : [];
    }
    if (!share.tripId) return [];
    return deps.store.listAssets(share.userId, { tripId: share.tripId, status: "ready" });
}

async function sharedAsset(deps: Deps, share: ShareRow, assetId: string): Promise<AssetRow | null> {
    const assets = await assetsForShare(deps, share);
    return assets.find((asset) => asset.id === assetId) ?? null;
}

function presentShare(row: ShareRow) {
    return {
        id: row.id,
        assetId: row.assetId,
        tripId: row.tripId,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        allowDownload: row.allowDownload,
        hasPassword: Boolean(row.passwordHash),
        createdAt: row.createdAt,
    };
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
    const body = await c.req.json().catch(() => null);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

function stringField(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    return typeof value === "string" ? value.trim() : "";
}

function stringOrNull(value: unknown): string | null {
    return typeof value === "string" && value ? value : null;
}

function trimBound(asset: AssetRow, key: "trimStartSec" | "trimEndSec"): number | null {
    const overlay = asset.overlay;
    if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) return null;
    const value = (overlay as Record<string, unknown>)[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}
