import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import type { Deps } from "../deps.js";
import { collapseCaptureGroups } from "../capture-groups.js";
import { acceptUpload, contentDisposition, planParts, quotaAllows, safeFilename } from "../files.js";
import { jsonError, parseRange } from "../http.js";
import { maxMeasuredSpeedMps, trackDistanceM } from "../gps-text.js";
import { captureStemFromFilename } from "../recorded-at.js";
import { type RenderPayload, readBlurBoxes } from "../render.js";
import { isFsStorage } from "../storage/fs.js";
import type { AssetRow, GpsPoint } from "../store/types.js";

export function registerLibrary(app: Hono, deps: Deps): void {
    app.get("/api/me", async (c) => {
        const user = await deps.store.findUserById(userId(c));
        if (!user) return jsonError(c, 401, "unauthenticated");
        const used = await deps.store.usageBytes(user.id);
        return c.json({
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            emailVerifiedAt: user.emailVerifiedAt,
            storageQuotaBytes: user.storageQuotaBytes,
            storageUsedBytes: used,
        });
    });

    app.patch("/api/me", async (c) => {
        const body = await readBody(c);
        const displayName = stringField(body, "displayName").slice(0, 80);
        if (!displayName) return jsonError(c, 400, "invalid_name");
        await deps.store.updateUserProfile(userId(c), displayName);
        return c.json({ ok: true });
    });

    app.get("/api/me/sessions", async (c) => {
        const rows = await deps.store.listSessions(userId(c));
        return c.json({
            sessions: rows.map((row) => ({
                id: row.id,
                createdAt: row.createdAt,
                lastSeenAt: row.lastSeenAt,
                userAgent: row.userAgent,
                current: row.id === c.get("sessionId"),
            })),
        });
    });

    app.delete("/api/me/sessions/:id", async (c) => {
        const ok = await deps.store.revokeSession(userId(c), c.req.param("id"), deps.now().toISOString());
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.get("/api/me/settings", async (c) => {
        return c.json({ document: await deps.store.getSettings(userId(c)) });
    });

    app.put("/api/me/settings", async (c) => {
        const body = await readBody(c);
        const document = settingsDocument(body.document);
        if (!document) return jsonError(c, 400, "invalid_settings");
        await deps.store.putSettings(userId(c), document, deps.now().toISOString());
        return c.json({ ok: true });
    });

    app.get("/api/storage-path", async (c) => {
        const pathValue = await deps.storagePath.get();
        return c.json({ path: pathValue, configured: pathValue != null });
    });

    app.put("/api/storage-path", async (c) => {
        const body = await readBody(c);
        const raw = stringField(body, "path");
        if (raw == null) return jsonError(c, 400, "invalid_storage_path");
        try {
            const changed = await deps.storagePath.set(raw);
            return c.json({ path: changed.path, configured: true, migrated: changed.migrated });
        } catch (err) {
            const code = err instanceof Error ? err.message : "invalid_storage_path";
            return jsonError(c, 400, code);
        }
    });

    app.get("/api/me/summary", async (c) => {
        const summary = await deps.store.summary(userId(c));
        return c.json({
            ...summary,
            recent: collapseCaptureGroups(summary.recent).map(presentAsset),
        });
    });

    app.get("/api/notifications", async (c) =>
        c.json({ notifications: await deps.store.listNotifications(userId(c)) }),
    );

    app.post("/api/notifications/:id/read", async (c) => {
        const ok = await deps.store.markNotificationRead(userId(c), c.req.param("id"), deps.now().toISOString());
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.post("/api/uploads", async (c) => {
        const body = await readBody(c);
        const filename = safeFilename(stringField(body, "filename"));
        const byteSize = numberField(body, "byteSize");
        if (!filename || byteSize == null) return jsonError(c, 400, "invalid_upload");
        const contentType = acceptUpload(filename, stringField(body, "contentType") || "application/octet-stream");
        if (!contentType) return jsonError(c, 415, "unsupported_type");
        const plan = planParts(byteSize);
        if (!plan) return jsonError(c, 400, "invalid_upload");
        if (byteSize > deps.env.maxUploadBytes) return jsonError(c, 413, "file_too_large");
        const storageError = await deps.storagePath.ensureReady();
        if (storageError) return jsonError(c, 409, storageError);
        const owner = userId(c);
        const user = await deps.store.findUserById(owner);
        if (!user) return jsonError(c, 401, "unauthenticated");
        const used = await deps.store.usageBytes(owner);
        if (!quotaAllows(used, byteSize, user.storageQuotaBytes)) return jsonError(c, 413, "quota_exceeded");
        const assetId = randomUUID();
        const now = deps.now().toISOString();
        const storageKey = `users/${owner}/assets/${assetId}/${filename}`;
        const created = await deps.storage.createMultipart(storageKey, contentType);
        const kindRaw = stringField(body, "kind");
        const asset = await deps.store.insertAsset({
            id: assetId,
            userId: owner,
            filename,
            contentType,
            byteSize,
            storageKey,
            kind: kindRaw === "export" ? "export" : kindRaw === "sidecar" ? "sidecar" : "original",
            folderId: uuidOrNull(body.folderId),
            batchId: uuidOrNull(body.batchId),
            createdAt: now,
        });
        const uploadId = randomUUID();
        await deps.store.insertUpload({
            id: uploadId,
            userId: owner,
            assetId: asset.id,
            s3UploadId: created.uploadId,
            partSize: plan.partSize,
            byteSize,
            status: "open",
            createdAt: now,
            expiresAt: new Date(deps.now().getTime() + 24 * 60 * 60 * 1000).toISOString(),
            completedAt: null,
        });
        return c.json({ uploadId, assetId: asset.id, partSize: plan.partSize, partCount: plan.partCount, filename });
    });

    app.get("/api/uploads", async (c) => {
        const rows = await deps.store.listOpenUploads(userId(c), deps.now().toISOString());
        const uploads = [];
        for (const row of rows) {
            const asset = await deps.store.getAsset(row.userId, row.assetId);
            const parts = await deps.store.listParts(row.id);
            uploads.push({
                uploadId: row.id,
                assetId: row.assetId,
                filename: asset?.filename ?? "",
                byteSize: row.byteSize,
                partSize: row.partSize,
                expiresAt: row.expiresAt,
                receivedParts: parts.map((part) => part.partNumber),
            });
        }
        return c.json({ uploads });
    });

    app.post("/api/uploads/:id/part-url", async (c) => {
        const upload = await openUpload(c, deps);
        if (!upload) return jsonError(c, 404, "not_found");
        const body = await readBody(c);
        const partNumber = numberField(body, "partNumber");
        const partCount = Math.ceil(upload.byteSize / upload.partSize);
        if (partNumber == null || partNumber < 1 || partNumber > partCount) return jsonError(c, 400, "invalid_part");
        const asset = await deps.store.getAsset(upload.userId, upload.assetId);
        if (!asset) return jsonError(c, 404, "not_found");
        if (isFsStorage(deps.storage)) {
            return c.json({ url: `/api/uploads/${upload.id}/part-data/${partNumber}`, partNumber });
        }
        const url = await deps.storage.presignPart(asset.storageKey, upload.s3UploadId, partNumber);
        return c.json({ url, partNumber });
    });

    app.put("/api/uploads/:id/part-data/:partNumber", async (c) => {
        const upload = await openUpload(c, deps);
        if (!upload) return jsonError(c, 404, "not_found");
        if (!isFsStorage(deps.storage)) return jsonError(c, 404, "not_found");
        const partNumber = Number(c.req.param("partNumber"));
        const partCount = Math.ceil(upload.byteSize / upload.partSize);
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount) {
            return jsonError(c, 400, "invalid_part");
        }
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const written = await deps.storage.writePart(upload.s3UploadId, partNumber, bytes);
        return c.json({ etag: written.etag, size: written.size }, 200);
    });

    app.post("/api/uploads/:id/parts", async (c) => {
        const upload = await openUpload(c, deps);
        if (!upload) return jsonError(c, 404, "not_found");
        const body = await readBody(c);
        const partNumber = numberField(body, "partNumber");
        const size = numberField(body, "size");
        let etag = stringField(body, "etag");
        const partCount = Math.ceil(upload.byteSize / upload.partSize);
        if (partNumber == null || size == null || partNumber < 1 || partNumber > partCount)
            return jsonError(c, 400, "invalid_part");
        if (etag.length > 200 || /[\r\n]/.test(etag)) return jsonError(c, 400, "invalid_part");
        if (!etag) {
            const asset = await deps.store.getAsset(upload.userId, upload.assetId);
            if (!asset) return jsonError(c, 404, "not_found");
            const remote = await deps.storage.listRemoteParts(asset.storageKey, upload.s3UploadId);
            etag = remote.find((part) => part.partNumber === partNumber)?.etag ?? "";
        }
        if (!etag) return jsonError(c, 400, "invalid_part");
        const expected =
            partNumber === partCount ? upload.byteSize - upload.partSize * (partCount - 1) : upload.partSize;
        if (size !== expected) return jsonError(c, 400, "invalid_part");
        await deps.store.savePart(upload.id, { partNumber, etag, size });
        return c.json({ ok: true });
    });

    app.post("/api/uploads/:id/complete", async (c) => {
        const upload = await openUpload(c, deps);
        if (!upload) return jsonError(c, 404, "not_found");
        const asset = await deps.store.getAsset(upload.userId, upload.assetId);
        if (!asset) return jsonError(c, 404, "not_found");
        const parts = await deps.store.listParts(upload.id);
        const partCount = Math.ceil(upload.byteSize / upload.partSize);
        if (parts.length !== partCount || parts.reduce((sum, part) => sum + part.size, 0) !== upload.byteSize) {
            return jsonError(c, 400, "incomplete_upload");
        }
        await deps.storage.completeMultipart(asset.storageKey, upload.s3UploadId, parts);
        const committed = await deps.store.commitUpload(upload.userId, upload.id, deps.now().toISOString());
        return c.json({ asset: committed ? presentAsset(committed) : null });
    });

    app.post("/api/uploads/:id/abort", async (c) => {
        const upload = await deps.store.getUpload(userId(c), c.req.param("id"));
        if (!upload) return jsonError(c, 404, "not_found");
        const asset = await deps.store.getAsset(upload.userId, upload.assetId);
        if (asset && upload.status === "open") {
            try {
                await deps.storage.abortMultipart(asset.storageKey, upload.s3UploadId);
            } catch {
                // Already aborted upstream. The local row still closes.
            }
        }
        await deps.store.abortUpload(upload.userId, upload.id, deps.now().toISOString());
        return c.json({ ok: true });
    });

    app.get("/api/assets", async (c) => {
        const channel = c.req.query("channel") || undefined;
        const surface = oneOf(c.req.query("surface"), ["library", "pending"] as const) ?? undefined;
        const rows = await deps.store.listAssets(userId(c), {
            q: c.req.query("q") || undefined,
            sort: oneOf(c.req.query("sort"), ["created", "recorded", "name", "size"] as const) ?? undefined,
            order: oneOf(c.req.query("order"), ["asc", "desc"] as const) ?? undefined,
            favorite: c.req.query("favorite") === "1",
            status: oneOf(c.req.query("status"), ["uploading", "processing", "ready", "failed"] as const) ?? undefined,
            folderId: c.req.query("folderId") || undefined,
            tripId: c.req.query("tripId") || undefined,
            collectionId: c.req.query("collectionId") || undefined,
            channel,
            review: oneOf(c.req.query("review"), ["pending", "approved"] as const) ?? undefined,
            kind: oneOf(c.req.query("kind"), ["original", "export", "poster", "sidecar"] as const) ?? undefined,
            surface,
        });
        // Pending/library show one card per capture; channel filter keeps every angle.
        const listed = surface && !channel ? collapseCaptureGroups(rows) : rows;
        return c.json({ assets: listed.map(presentAsset) });
    });

    app.get("/api/assets/:id", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const tags = await deps.store.tagsForAsset(asset.userId, asset.id);
        const collectionIds = await deps.store.listCollectionIdsForAsset(asset.userId, asset.id);
        return c.json({ asset: { ...presentAsset(asset), tags, collectionIds } });
    });

    // Same capture's camera angles (front/rear/interior) for multichannel open.
    app.get("/api/assets/:id/channels", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const group = await channelGroup(deps, asset);
        return c.json({ assets: group.map(presentAsset) });
    });

    app.post("/api/assets/:id/retry", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        if (asset.status !== "failed") return jsonError(c, 409, "not_failed");
        const now = deps.now().toISOString();
        await deps.store.updateAsset(asset.id, { status: "processing", error: null }, now);
        await deps.store.enqueueJob({
            id: randomUUID(),
            userId: asset.userId,
            assetId: asset.id,
            kind: "ingest",
            status: "queued",
            attempts: 0,
            maxAttempts: 5,
            runAfter: now,
            lockedAt: null,
            lockedBy: null,
            lastError: null,
        });
        const refreshed = await deps.store.getAsset(userId(c), asset.id);
        return c.json({ asset: refreshed ? presentAsset(refreshed) : null });
    });

    app.patch("/api/assets/:id", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const body = await readBody(c);
        const now = deps.now().toISOString();
        const pointCount = numberField(body, "pointCount");
        const description = Object.hasOwn(body, "description") ? stringField(body, "description") : undefined;
        if (description !== undefined && description.length === 0) return jsonError(c, 400, "description_required");
        if (description !== undefined && description.length > 4000) return jsonError(c, 400, "invalid_description");
        let overlay: Record<string, unknown> | undefined;
        if (Object.hasOwn(body, "overlay")) {
            const parsed = readOverlay(body.overlay);
            if (!parsed) return jsonError(c, 400, "invalid_overlay");
            overlay = parsed;
        }
        const visibility = Object.hasOwn(body, "visibility") ? readVisibility(body.visibility) : undefined;
        if (Object.hasOwn(body, "visibility") && !visibility) return jsonError(c, 400, "invalid_visibility");
        await deps.store.updateAsset(
            asset.id,
            {
                recordedAt: stringField(body, "recordedAt") || undefined,
                durationSec: numberField(body, "durationSec") ?? undefined,
                channel: stringField(body, "channel") || undefined,
                cameraLabel: stringField(body, "cameraLabel") || undefined,
                hasGps: typeof body.hasGps === "boolean" ? body.hasGps : undefined,
                distanceM: numberField(body, "distanceM") ?? undefined,
                maxSpeedMps: numberField(body, "maxSpeedMps") ?? undefined,
                tripId: Object.hasOwn(body, "tripId") ? uuidOrNull(body.tripId) : undefined,
                description,
                overlay,
                visibility: visibility ?? undefined,
            },
            now,
        );
        if (pointCount != null) {
            await deps.store.upsertGpsSummary({
                id: randomUUID(),
                userId: asset.userId,
                assetId: asset.id,
                pointCount,
                startedAt: stringField(body, "recordedAt") || null,
                endedAt: null,
                distanceM: numberField(body, "distanceM"),
                maxSpeedMps: numberField(body, "maxSpeedMps"),
                createdAt: now,
            });
        }
        const next = await deps.store.getAsset(asset.userId, asset.id);
        return c.json({ asset: next ? presentAsset(next) : null });
    });

    app.delete("/api/assets/:id", async (c) => {
        const owner = userId(c);
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        // One list card represents the whole capture — remove every angle with it.
        const group = await channelGroup(deps, asset);
        const doomed: AssetRow[] = [];
        const seen = new Set<string>();
        for (const member of group) {
            for (const row of await deps.store.takeAssetTree(owner, member.id)) {
                if (seen.has(row.id)) continue;
                seen.add(row.id);
                doomed.push(row);
            }
        }
        if (doomed.length === 0) return jsonError(c, 404, "not_found");
        // DB rows are already gone; object cleanup must not stall the UI.
        void Promise.all(
            doomed.flatMap((row) => [
                deps.storage.delete(row.storageKey).catch(() => undefined),
                row.posterStorageKey
                    ? deps.storage.delete(row.posterStorageKey).catch(() => undefined)
                    : Promise.resolve(),
            ]),
        );
        return c.json({ ok: true });
    });

    app.get("/api/tracks", async (c) => {
        const tracks = await deps.store.listApprovedTracks(userId(c));
        return c.json({ tracks });
    });

    app.get("/api/assets/:id/gps", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        return c.json({ points: await deps.store.gpsPoints(asset.id) });
    });

    app.post("/api/assets/:id/approve", async (c) => approveAsset(c, deps));

    app.get("/api/assets/:id/content", async (c) => streamAsset(c, deps, false));
    app.get("/api/assets/:id/poster", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset?.posterStorageKey) return jsonError(c, 404, "not_found");
        try {
            const opened = await deps.storage.open(asset.posterStorageKey);
            return new Response(opened.body, {
                status: 200,
                headers: {
                    "content-type": "image/jpeg",
                    "content-length": String(opened.contentLength),
                    "cache-control": "private, max-age=3600",
                    "x-content-type-options": "nosniff",
                },
            });
        } catch {
            return jsonError(c, 404, "not_found");
        }
    });

    app.post("/api/assets/:id/favorite", async (c) => {
        const body = await readBody(c);
        const ok = await deps.store.setFavorite(
            userId(c),
            c.req.param("id"),
            body.on !== false,
            deps.now().toISOString(),
        );
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.put("/api/assets/:id/tags", async (c) => {
        const body = await readBody(c);
        const names = Array.isArray(body.names)
            ? body.names.filter((name): name is string => typeof name === "string")
            : [];
        const tags = await deps.store.replaceTags(userId(c), c.req.param("id"), names);
        return c.json({ tags });
    });

    app.get("/api/trips", async (c) => c.json({ trips: await deps.store.listTrips(userId(c)) }));
    app.post("/api/trips", async (c) => {
        const body = await readBody(c);
        const now = deps.now().toISOString();
        const row = {
            id: randomUUID(),
            userId: userId(c),
            folderId: null,
            title: stringField(body, "title").slice(0, 160) || "Fahrt",
            startedAt: stringField(body, "startedAt") || null,
            endedAt: stringField(body, "endedAt") || null,
            distanceM: numberField(body, "distanceM"),
            avgSpeedMps: numberField(body, "avgSpeedMps"),
            maxSpeedMps: numberField(body, "maxSpeedMps"),
            startLabel: stringField(body, "startLabel") || null,
            endLabel: stringField(body, "endLabel") || null,
            notes: stringField(body, "notes"),
            eventCount: numberField(body, "eventCount") ?? 0,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
        };
        await deps.store.insertTrip(row);
        const assetIds = Array.isArray(body.assetIds)
            ? body.assetIds.filter((id): id is string => typeof id === "string")
            : [];
        for (const assetId of assetIds) {
            const asset = await deps.store.getAsset(row.userId, assetId);
            if (asset) await deps.store.updateAsset(asset.id, { tripId: row.id }, now);
        }
        return c.json({ trip: row });
    });

    app.patch("/api/trips/:id", async (c) => {
        const body = await readBody(c);
        const trip = await deps.store.updateTrip(
            userId(c),
            c.req.param("id"),
            {
                title: stringField(body, "title") || undefined,
                notes: Object.hasOwn(body, "notes") ? stringField(body, "notes") : undefined,
                distanceM: numberField(body, "distanceM") ?? undefined,
                maxSpeedMps: numberField(body, "maxSpeedMps") ?? undefined,
                eventCount: numberField(body, "eventCount") ?? undefined,
            },
            deps.now().toISOString(),
        );
        if (!trip) return jsonError(c, 404, "not_found");
        return c.json({ trip });
    });

    app.delete("/api/trips/:id", async (c) => {
        const ok = await deps.store.softDeleteTrip(userId(c), c.req.param("id"), deps.now().toISOString());
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.get("/api/folders", async (c) => c.json({ folders: await deps.store.listFolders(userId(c)) }));
    app.post("/api/folders", async (c) => {
        const body = await readBody(c);
        const name = stringField(body, "name").slice(0, 80);
        if (!name) return jsonError(c, 400, "invalid_name");
        const row = {
            id: randomUUID(),
            userId: userId(c),
            parentId: uuidOrNull(body.parentId),
            name,
            createdAt: deps.now().toISOString(),
        };
        await deps.store.insertFolder(row);
        return c.json({ folder: row });
    });
    app.delete("/api/folders/:id", async (c) => {
        const ok = await deps.store.deleteFolder(userId(c), c.req.param("id"));
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.get("/api/collections", async (c) => c.json({ collections: await deps.store.listCollections(userId(c)) }));
    app.post("/api/collections", async (c) => {
        const name = stringField(await readBody(c), "name").slice(0, 80);
        if (!name) return jsonError(c, 400, "invalid_name");
        const row = {
            id: randomUUID(),
            userId: userId(c),
            name,
            visibility: "private" as const,
            createdAt: deps.now().toISOString(),
        };
        await deps.store.insertCollection(row);
        return c.json({ collection: row });
    });
    app.patch("/api/collections/:id", async (c) => {
        const body = await readBody(c);
        const name = Object.hasOwn(body, "name") ? stringField(body, "name").slice(0, 80) : undefined;
        const visibility = readVisibility(body.visibility);
        if (name !== undefined && !name) return jsonError(c, 400, "invalid_name");
        if (Object.hasOwn(body, "visibility") && !visibility) return jsonError(c, 400, "invalid_visibility");
        const updated = await deps.store.updateCollection(userId(c), c.req.param("id"), {
            ...(name !== undefined ? { name } : {}),
            ...(visibility ? { visibility } : {}),
        });
        if (!updated) return jsonError(c, 404, "not_found");
        return c.json({ collection: updated });
    });
    app.post("/api/collections/:id/assets", async (c) => {
        const assetId = stringField(await readBody(c), "assetId");
        const ok = await deps.store.addCollectionAsset(userId(c), c.req.param("id"), assetId);
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });
    app.delete("/api/collections/:id/assets/:assetId", async (c) => {
        const ok = await deps.store.removeCollectionAsset(userId(c), c.req.param("id"), c.req.param("assetId"));
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.get("/api/notes", async (c) =>
        c.json({
            notes: await deps.store.listNotes(userId(c), {
                assetId: c.req.query("assetId") || undefined,
                tripId: c.req.query("tripId") || undefined,
            }),
        }),
    );
    app.post("/api/notes", async (c) => {
        const body = await readBody(c);
        const assetId = uuidOrNull(body.assetId);
        const tripId = uuidOrNull(body.tripId);
        const text = stringField(body, "body").slice(0, 4000);
        if (!text || (!assetId && !tripId)) return jsonError(c, 400, "invalid_note");
        if (assetId && !(await deps.store.getAsset(userId(c), assetId))) return jsonError(c, 404, "not_found");
        if (tripId && !(await deps.store.getTrip(userId(c), tripId))) return jsonError(c, 404, "not_found");
        const now = deps.now().toISOString();
        const row = {
            id: randomUUID(),
            userId: userId(c),
            assetId,
            tripId,
            body: text,
            createdAt: now,
            updatedAt: now,
        };
        await deps.store.insertNote(row);
        return c.json({ note: row });
    });
    app.patch("/api/notes/:id", async (c) => {
        const note = await deps.store.updateNote(
            userId(c),
            c.req.param("id"),
            stringField(await readBody(c), "body").slice(0, 4000),
            deps.now().toISOString(),
        );
        if (!note) return jsonError(c, 404, "not_found");
        return c.json({ note });
    });
    app.delete("/api/notes/:id", async (c) => {
        const ok = await deps.store.deleteNote(userId(c), c.req.param("id"));
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });

    app.get("/api/projects", async (c) => c.json({ projects: await deps.store.listProjects(userId(c)) }));
    app.post("/api/projects", async (c) => {
        const body = await readBody(c);
        const assetIds = Array.isArray(body.assetIds)
            ? body.assetIds.filter((id): id is string => typeof id === "string")
            : [];
        for (const assetId of assetIds) {
            if (!(await deps.store.getAsset(userId(c), assetId))) return jsonError(c, 404, "not_found");
        }
        const now = deps.now().toISOString();
        const row = {
            id: randomUUID(),
            userId: userId(c),
            tripId: uuidOrNull(body.tripId),
            title: stringField(body, "title").slice(0, 160) || "Projekt",
            state: body.state ?? {},
            assetIds,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
        };
        await deps.store.insertProject(row);
        return c.json({ project: row });
    });
    app.get("/api/projects/:id", async (c) => {
        const project = await deps.store.getProject(userId(c), c.req.param("id"));
        if (!project) return jsonError(c, 404, "not_found");
        return c.json({ project });
    });
    app.patch("/api/projects/:id", async (c) => {
        const body = await readBody(c);
        const assetIds = Array.isArray(body.assetIds)
            ? body.assetIds.filter((id): id is string => typeof id === "string")
            : undefined;
        if (assetIds) {
            for (const assetId of assetIds) {
                if (!(await deps.store.getAsset(userId(c), assetId))) return jsonError(c, 404, "not_found");
            }
        }
        const project = await deps.store.updateProject(
            userId(c),
            c.req.param("id"),
            {
                title: stringField(body, "title") || undefined,
                state: Object.hasOwn(body, "state") ? body.state : undefined,
                assetIds,
                tripId: Object.hasOwn(body, "tripId") ? uuidOrNull(body.tripId) : undefined,
            },
            deps.now().toISOString(),
        );
        if (!project) return jsonError(c, 404, "not_found");
        return c.json({ project });
    });
    app.delete("/api/projects/:id", async (c) => {
        const ok = await deps.store.softDeleteProject(userId(c), c.req.param("id"), deps.now().toISOString());
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
    });
}

async function streamAsset(c: Context, deps: Deps, _shared: boolean): Promise<Response> {
    const id = c.req.param("id") ?? "";
    const asset = await deps.store.getAsset(userId(c), id);
    if (!asset) return jsonError(c, 404, "not_found");
    if (asset.status !== "ready") return jsonError(c, 409, "not_ready");
    return streamStored(c, deps, asset, c.req.query("download") === "1");
}

export async function streamStored(c: Context, deps: Deps, asset: AssetRow, download: boolean): Promise<Response> {
    const range = parseRange(c.req.header("range"), asset.byteSize);
    if (range === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${asset.byteSize}` } });
    }
    const opened = await deps.storage.open(asset.storageKey, range ? `bytes=${range.start}-${range.end}` : undefined);
    const headers = new Headers({
        "content-type": asset.contentType,
        "content-length": String(opened.contentLength),
        "accept-ranges": "bytes",
        "content-disposition": contentDisposition(asset.filename, download),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow",
    });
    if (opened.contentRange) headers.set("content-range", opened.contentRange);
    return new Response(opened.body, { status: opened.status, headers });
}

const CHANNEL_ORDER: Record<string, number> = {
    front: 0,
    rear: 1,
    interior: 2,
    side: 3,
};

/** Ready original videos that belong to the same multi-camera capture. */
async function channelGroup(deps: Deps, asset: AssetRow): Promise<AssetRow[]> {
    const byId = new Map<string, AssetRow>();
    byId.set(asset.id, asset);
    const stem = captureStemFromFilename(asset.filename);

    const take = (row: AssetRow): void => {
        if (row.kind !== "original" || !row.contentType.startsWith("video/")) return;
        if (row.id !== asset.id && row.status !== "ready") return;
        if (row.id === asset.id) {
            byId.set(row.id, row);
            return;
        }
        if (stem) {
            if (captureStemFromFilename(row.filename) === stem) byId.set(row.id, row);
            return;
        }
        if (
            asset.batchId &&
            row.batchId === asset.batchId &&
            asset.recordedAt &&
            row.recordedAt &&
            asset.recordedAt === row.recordedAt
        ) {
            byId.set(row.id, row);
        }
    };

    if (asset.batchId) {
        for (const row of await deps.store.assetsInBatch(asset.userId, asset.batchId)) take(row);
    }
    if (stem) {
        for (const row of await deps.store.listVideosWithFilenamePrefix(asset.userId, stem)) take(row);
    }

    // One recording per camera: a library export replaces its own original's channel.
    const byChannel = new Map<string, AssetRow>();
    if (asset.channel) byChannel.set(asset.channel, asset);
    const members: AssetRow[] = [];
    for (const row of byId.values()) {
        if (!row.channel) {
            members.push(row);
            continue;
        }
        const owner = byChannel.get(row.channel);
        if (owner && owner.id !== row.id) continue;
        byChannel.set(row.channel, row);
        members.push(row);
    }
    return members.sort((left, right) => {
        const leftRank = CHANNEL_ORDER[left.channel ?? ""] ?? 50;
        const rightRank = CHANNEL_ORDER[right.channel ?? ""] ?? 50;
        if (leftRank !== rightRank) return leftRank - rightRank;
        return left.filename.localeCompare(right.filename);
    });
}

function presentAsset(asset: AssetRow) {
    return {
        id: asset.id,
        folderId: asset.folderId,
        tripId: asset.tripId,
        kind: asset.kind,
        filename: asset.filename,
        contentType: asset.contentType,
        byteSize: asset.byteSize,
        sha256: asset.sha256,
        status: asset.status,
        error: asset.error,
        durationSec: asset.durationSec,
        width: asset.width,
        height: asset.height,
        recordedAt: asset.recordedAt,
        cameraLabel: asset.cameraLabel,
        channel: asset.channel,
        hasGps: asset.hasGps,
        distanceM: asset.distanceM,
        maxSpeedMps: asset.maxSpeedMps,
        hasPoster: Boolean(asset.posterStorageKey),
        reviewStatus: asset.reviewStatus,
        description: asset.description,
        overlay: asset.overlay,
        parentAssetId: asset.parentAssetId,
        batchId: asset.batchId,
        visibility: asset.visibility,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
    };
}

function readVisibility(value: unknown): "private" | "unlisted" | "public" | null {
    return value === "private" || value === "unlisted" || value === "public" ? value : null;
}

async function openUpload(c: Context, deps: Deps) {
    const upload = await deps.store.getUpload(userId(c), c.req.param("id") ?? "");
    if (!upload) return null;
    if (upload.status !== "open") return null;
    if (upload.expiresAt <= deps.now().toISOString()) return null;
    return upload;
}

function userId(c: Context): string {
    return c.get("userId");
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
    const body = await c.req.json().catch(() => null);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

function stringField(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    return typeof value === "string" ? value.trim() : "";
}

function numberField(body: Record<string, unknown>, key: string): number | null {
    const value = body[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    return value;
}

function uuidOrNull(value: unknown): string | null {
    return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

async function approveAsset(c: Context, deps: Deps): Promise<Response> {
    const asset = await deps.store.getAsset(userId(c), c.req.param("id") ?? "");
    if (!asset || asset.kind !== "original") return jsonError(c, 404, "not_found");
    if (asset.status !== "ready" || !asset.contentType.startsWith("video/")) return jsonError(c, 409, "not_ready");
    if (asset.reviewStatus === "approved") return jsonError(c, 409, "already_approved");
    const body = await readBody(c);
    const description = (stringField(body, "description") || asset.description).trim();
    if (!description || description.length > 4000) return jsonError(c, 400, "description_required");
    const overlay = body.overlay && typeof body.overlay === "object" ? body.overlay : asset.overlay;
    const startSec = Math.max(0, numberField(body, "startSec") ?? 0);
    const endSec = numberField(body, "endSec");
    const duration = asset.durationSec;
    const full = endSec == null || (duration != null && startSec <= 0.05 && endSec >= duration - 0.05);
    if (!full && (endSec == null || endSec - startSec < 0.2)) return jsonError(c, 400, "invalid_range");
    const exportId = randomUUID();
    const now = deps.now().toISOString();
    const filename = asset.filename;
    const storageKey = `users/${asset.userId}/assets/${exportId}/${filename}`;
    const blur = readBlurBoxes(body.blur);
    let posterStorageKey: string | null = null;
    if (asset.posterStorageKey) {
        posterStorageKey = `${storageKey}.poster.jpg`;
        await deps.storage.copy(asset.posterStorageKey, posterStorageKey);
    }
    const cut = full || duration == null ? duration : (endSec as number) - startSec;
    const recordedAt =
        asset.recordedAt && startSec > 0
            ? new Date(Date.parse(asset.recordedAt) + startSec * 1000).toISOString()
            : asset.recordedAt;
    await deps.store.insertAsset({
        id: exportId,
        userId: asset.userId,
        filename,
        contentType: asset.contentType,
        byteSize: 0,
        storageKey,
        kind: "export",
        parentAssetId: asset.id,
        createdAt: now,
    });
    await deps.store.updateAsset(
        exportId,
        {
            // The render job cuts (and blurs) on the worker; the clip turns ready there.
            status: "processing",
            reviewStatus: "approved",
            description,
            overlay,
            posterStorageKey,
            durationSec: cut,
            width: asset.width,
            height: asset.height,
            recordedAt,
            cameraLabel: asset.cameraLabel,
            channel: asset.channel,
            sha256: full && blur.length === 0 ? asset.sha256 : null,
            error: null,
        },
        now,
    );
    const payload: RenderPayload = {
        sourceAssetId: asset.id,
        startSec: full ? 0 : startSec,
        endSec: full ? null : (endSec as number),
        blur,
    };
    await deps.store.enqueueJob({
        id: randomUUID(),
        userId: asset.userId,
        assetId: exportId,
        kind: "render",
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        runAfter: now,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        payload,
    });
    await deps.store.updateAsset(asset.id, { reviewStatus: "approved", description, overlay }, now);
    // Prefer the browser track (already clipped to the export range). Fall back
    // to the stored original when the client sent none.
    const clientPoints = readGpsPoints(body.points);
    const points =
        clientPoints.length > 0
            ? clientPoints
            : shiftPoints(await deps.store.gpsPoints(asset.id), startSec, full ? null : (endSec as number));
    if (points.length > 0) {
        const distanceM = trackDistanceM(points);
        await deps.store.upsertGpsSummary({
            id: randomUUID(),
            userId: asset.userId,
            assetId: exportId,
            pointCount: points.length,
            startedAt: recordedAt,
            endedAt: null,
            distanceM,
            maxSpeedMps: maxMeasuredSpeedMps(points) ?? asset.maxSpeedMps,
            createdAt: now,
            points,
        });
        await deps.store.updateAsset(exportId, { hasGps: true, distanceM }, now);
    }
    const saved = await deps.store.getAsset(asset.userId, exportId);
    return c.json({ asset: saved ? presentAsset(saved) : null });
}

function readOverlay(value: unknown): Record<string, unknown> | null {
    if (value === null) return {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    const overlay: Record<string, unknown> = { ...raw };
    if (Object.hasOwn(raw, "markers")) {
        if (!Array.isArray(raw.markers)) return null;
        const markers: { offsetSec: number; text: string }[] = [];
        for (const item of raw.markers.slice(0, 500)) {
            if (!item || typeof item !== "object") continue;
            const row = item as { offsetSec?: unknown; text?: unknown };
            const offsetSec = typeof row.offsetSec === "number" ? row.offsetSec : Number(row.offsetSec);
            const text = typeof row.text === "string" ? row.text.trim() : "";
            if (!Number.isFinite(offsetSec) || offsetSec < 0 || !text || text.length > 500) continue;
            markers.push({ offsetSec, text });
        }
        overlay.markers = markers;
    }
    return overlay;
}

function shiftPoints(points: GpsPoint[], startSec: number, endSec: number | null): GpsPoint[] {
    return points
        .filter((point) => point.t >= startSec - 0.001 && (endSec == null || point.t <= endSec + 0.001))
        .map((point) => ({
            lat: point.lat,
            lon: point.lon,
            t: Math.max(0, point.t - startSec),
            ...(point.speedMps !== undefined ? { speedMps: point.speedMps } : {}),
            ...(point.bearingDeg !== undefined ? { bearingDeg: point.bearingDeg } : {}),
            ...(point.accelXg !== undefined ? { accelXg: point.accelXg } : {}),
            ...(point.accelYg !== undefined ? { accelYg: point.accelYg } : {}),
            ...(point.accelZg !== undefined ? { accelZg: point.accelZg } : {}),
        }));
}

function readGpsPoints(value: unknown): GpsPoint[] {
    if (!Array.isArray(value)) return [];
    const points: GpsPoint[] = [];
    for (const item of value) {
        if (!item || typeof item !== "object") continue;
        const row = item as {
            lat?: unknown;
            lon?: unknown;
            t?: unknown;
            speedMps?: unknown;
            bearingDeg?: unknown;
            accelXg?: unknown;
            accelYg?: unknown;
            accelZg?: unknown;
        };
        const lat = typeof row.lat === "number" ? row.lat : Number(row.lat);
        const lon = typeof row.lon === "number" ? row.lon : Number(row.lon);
        const t = typeof row.t === "number" ? row.t : Number(row.t);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(t)) continue;
        if (lat === 0 && lon === 0) continue;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || t < 0) continue;
        const point: GpsPoint = { lat, lon, t };
        if (typeof row.speedMps === "number" && Number.isFinite(row.speedMps) && row.speedMps >= 0) {
            point.speedMps = row.speedMps;
        }
        if (typeof row.bearingDeg === "number" && Number.isFinite(row.bearingDeg)) point.bearingDeg = row.bearingDeg;
        const accelXg = typeof row.accelXg === "number" ? row.accelXg : Number(row.accelXg);
        const accelYg = typeof row.accelYg === "number" ? row.accelYg : Number(row.accelYg);
        const accelZg = typeof row.accelZg === "number" ? row.accelZg : Number(row.accelZg);
        if (Number.isFinite(accelXg)) point.accelXg = accelXg;
        if (Number.isFinite(accelYg)) point.accelYg = accelYg;
        if (Number.isFinite(accelZg)) point.accelZg = accelZg;
        points.push(point);
        if (points.length >= 20_000) break;
    }
    return points;
}

function settingsDocument(value: unknown): Record<string, string> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const document: Record<string, string> = {};
    const entries = Object.entries(value);
    if (entries.length > 200) return null;
    let bytes = 0;
    for (const [key, item] of entries) {
        if (key.length > 120 || typeof item !== "string" || item.length > 20_000) return null;
        bytes += key.length + item.length;
        if (bytes > 100_000) return null;
        document[key] = item;
    }
    return document;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): T | null {
    return allowed.includes(value as T) ? (value as T) : null;
}
