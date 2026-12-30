import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import type { Deps } from "../deps.js";
import {
    captureGroups,
    channelOf,
    collapseCaptureGroups,
    compareChannels,
    isGroupedOriginal,
    leadOf,
    recordedAtOf,
} from "../capture-groups.js";
import { discardDuplicateUpload } from "../duplicate-upload.js";
import { acceptUpload, contentDisposition, planParts, safeFilename } from "../files.js";
import { jsonError, parseRange, peerAddress, readBody, stringField } from "../http.js";
import { isJpeg, MAX_POSTER_BYTES, posterStorageKeyFor } from "../poster.js";
import { announceUploadBatch, failedSteps, listProcessing } from "../processing-state.js";
import { isFsStorage } from "../storage/fs.js";
import type { AssetRow } from "../store/types.js";
import { streamStored } from "../stream-response.js";
import { createUploadLimit } from "../upload-limit.js";

export function registerLibrary(app: Hono, deps: Deps): void {
    app.get("/api/me", async (c) => {
        const user = await deps.store.findUserById(userId(c));
        if (!user) return jsonError(c, 401, "unauthenticated");
        const used = await deps.store.usageBytes(user.id);
        return c.json({
            id: user.id,
            email: user.email,
            username: user.username,
            displayName: user.displayName,
            emailVerifiedAt: user.emailVerifiedAt,
            storageUsedBytes: used,
        });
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
        const owner = userId(c);
        const summary = await deps.store.summary(owner);
        const listed = collapseCaptureGroups(await deps.store.listAssets(owner, { surface: "library" }));
        return c.json({
            ...summary,
            videos: listed.length,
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

    const uploadLimit = createUploadLimit(deps.env);
    app.get("/api/upload-limit", (c) => {
        c.header("cache-control", "no-store");
        return c.json(uploadLimit({ headers: c.req.raw.headers, peer: peerAddress(c) }));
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
        const expected = expectedPartSize(upload, partNumber);
        if (Number(c.req.header("content-length") ?? 0) > expected) return jsonError(c, 400, "invalid_part");
        const body = c.req.raw.body ?? [];
        const written = await deps.storage.writePart(
            upload.s3UploadId,
            partNumber,
            body as AsyncIterable<Uint8Array>,
            expected,
        );
        if (!written) return jsonError(c, 400, "invalid_part");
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
        if (size !== expectedPartSize(upload, partNumber)) return jsonError(c, 400, "invalid_part");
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
        const body = await readBody(c);
        await deps.storage.completeMultipart(asset.storageKey, upload.s3UploadId, parts);
        // A resumed upload joins the queue it is finished in.
        const batchId = asset.kind === "export" ? null : (uuidOrNull(body.batchId) ?? asset.batchId);
        if (batchId && Array.isArray(body.expected)) {
            if (batchId !== asset.batchId)
                await deps.store.updateAsset(asset.id, { batchId }, deps.now().toISOString());
            // Before the commit, so the worker never sees this file without its queue.
            await announceUploadBatch(deps, upload.userId, batchId, body.expected);
        }
        let sha256: string | undefined;
        if (asset.kind === "original") {
            const head = await deps.storage.head(asset.storageKey);
            if (head && head.size === asset.byteSize) sha256 = await deps.storage.sha256(asset.storageKey);
        }
        const committed = await deps.store.commitUpload(upload.userId, upload.id, deps.now().toISOString(), sha256);
        if (committed === "duplicate") {
            await discardDuplicateUpload(deps, upload, asset);
            return jsonError(c, 409, "duplicate_asset");
        }
        return c.json({ asset: committed ? presentAsset(committed) : null });
    });

    // Refreshes or ends the announcement of files still queued in the browser.
    app.put("/api/upload-batches/:id", async (c) => {
        const batchId = uuidOrNull(c.req.param("id"));
        const body = await readBody(c);
        if (!batchId || !Array.isArray(body.expected)) return jsonError(c, 400, "invalid_upload");
        await announceUploadBatch(deps, userId(c), batchId, body.expected);
        return c.json({ ok: true });
    });

    app.get("/api/processing", async (c) => {
        const ids = (c.req.query("ids") ?? "")
            .split(",")
            .map(uuidOrNull)
            .filter((id): id is string => id != null)
            .slice(0, 100);
        return c.json({ assets: await listProcessing(deps, userId(c), ids) });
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
        const playable = group.filter((row) => row.id === asset.id || row.status === "ready");
        return c.json({ assets: playable.map(presentAsset) });
    });

    app.post("/api/assets/:id/retry", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        if (asset.status !== "failed") return jsonError(c, 409, "not_failed");
        const now = deps.now().toISOString();
        await deps.store.setProcessingSteps(asset.id, null, "replace");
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
        // One list card represents the whole capture on its list — remove every angle of it.
        const group = await channelGroup(deps, asset, true);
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
            doomed.flatMap((row) =>
                [row.storageKey, row.posterStorageKey, row.playbackStorageKey]
                    .filter((key): key is string => Boolean(key))
                    .map((key) => deps.storage.delete(key).catch(() => undefined)),
            ),
        );
        return c.json({ ok: true });
    });

    app.get("/api/tracks", async (c) => {
        const tracks = await deps.store.listApprovedTracks(userId(c));
        return c.json({ tracks: await oneTrackPerCapture(deps, userId(c), tracks) });
    });

    app.get("/api/assets/:id/gps", async (c) => {
        const asset = await deps.store.getAsset(userId(c), c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        return c.json({ points: await deps.store.gpsPoints(asset.id) });
    });

    app.post("/api/assets/:id/approve", async (c) => approveAsset(c, deps));
    app.post("/api/assets/:id/trim", async (c) => updateTrim(c, deps));

    app.get("/api/assets/:id/content", async (c) => streamAsset(c, deps));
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
                    // Posters can be replaced from the editor; a long max-age would keep the old JPEG.
                    "cache-control": "private, no-cache",
                    "x-content-type-options": "nosniff",
                },
            });
        } catch {
            return jsonError(c, 404, "not_found");
        }
    });

    app.put("/api/assets/:id/poster", async (c) => {
        const owner = userId(c);
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        if (!asset.contentType.startsWith("video/") || asset.status !== "ready") {
            return jsonError(c, 409, "not_ready");
        }
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_POSTER_BYTES) {
            return jsonError(c, 413, "poster_too_large");
        }
        if (!isJpeg(bytes)) return jsonError(c, 400, "invalid_poster");
        const posterStorageKey = posterStorageKeyFor(asset);
        await deps.storage.put(posterStorageKey, bytes, "image/jpeg");
        if (asset.posterStorageKey && asset.posterStorageKey !== posterStorageKey) {
            await deps.storage.delete(asset.posterStorageKey).catch(() => undefined);
        }
        await deps.store.updateAsset(asset.id, { posterStorageKey }, deps.now().toISOString());
        const next = await deps.store.getAsset(owner, asset.id);
        return c.json({ asset: next ? presentAsset(next) : null });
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
    app.delete("/api/collections/:id", async (c) => {
        const ok = await deps.store.deleteCollection(userId(c), c.req.param("id"));
        if (!ok) return jsonError(c, 404, "not_found");
        return c.json({ ok: true });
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

/**
 * The editor asks for `playback=1` only once `hasPlayback` is set, so one URL
 * never switches files under a playing element.
 */
async function streamAsset(c: Context, deps: Deps): Promise<Response> {
    const id = c.req.param("id") ?? "";
    const asset = await deps.store.getAsset(userId(c), id);
    if (!asset) return jsonError(c, 404, "not_found");
    if (asset.status !== "ready") return jsonError(c, 409, "not_ready");
    return streamStored(c, deps, asset, {
        download: c.req.query("download") === "1",
        playback: c.req.query("playback") === "1",
    });
}

/**
 * Original videos of the same multi-camera capture and review status. A
 * camera approved on its own and one still pending sit on different lists,
 * so opening, trimming or deleting one leaves the other alone. Siblings that
 * are not ready stay out, except failed ones when `withFailed` asks for them.
 */
async function channelGroup(deps: Deps, asset: AssetRow, withFailed = false): Promise<AssetRow[]> {
    if (asset.kind === "export" && asset.batchId) return approvedClips(deps, asset, asset.batchId);
    if (!isGroupedOriginal(asset)) return [asset];
    const others = (await deps.store.listOriginalVideos(asset.userId)).filter((row) => row.id !== asset.id);
    const group = captureGroups([asset, ...others]).find((capture) => capture.slots.has(asset.id));
    return (group?.members ?? [asset]).filter(
        (row) =>
            row.id === asset.id ||
            (row.reviewStatus === asset.reviewStatus &&
                (row.status === "ready" || (withFailed && row.status === "failed"))),
    );
}

/**
 * Sibling cameras carry the same route. The map gets one track per capture,
 * under the id of the row the library lists for it.
 */
async function oneTrackPerCapture<T extends { assetId: string; filename: string }>(
    deps: Deps,
    owner: string,
    tracks: T[],
): Promise<T[]> {
    if (tracks.length === 0) return tracks;
    const byAsset = new Map(tracks.map((track) => [track.assetId, track]));
    const shown = new Map<string, T>();
    const dropped = new Set<string>();
    for (const group of captureGroups(await deps.store.listAssets(owner, { surface: "library" }))) {
        const track = group.members.map((member) => byAsset.get(member.id)).find((found) => found !== undefined);
        if (!track) continue;
        const lead = leadOf(group);
        shown.set(track.assetId, { ...track, assetId: lead.id, filename: lead.filename });
        for (const member of group.members) if (member.id !== track.assetId) dropped.add(member.id);
    }
    return tracks.filter((track) => !dropped.has(track.assetId)).map((track) => shown.get(track.assetId) ?? track);
}

/** Camera angles cut by one approval, including clips the worker still renders. */
async function approvedClips(deps: Deps, asset: AssetRow, batchId: string): Promise<AssetRow[]> {
    const rows = await deps.store.assetsInBatch(asset.userId, batchId);
    return sortByChannel(
        rows.filter((row) => row.id === asset.id || (row.kind === "export" && row.contentType.startsWith("video/"))),
    );
}

function sortByChannel(members: AssetRow[]): AssetRow[] {
    return members.sort(compareChannels);
}

export function presentAsset(asset: AssetRow) {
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
        recordedAt: recordedAtOf(asset),
        cameraLabel: asset.cameraLabel,
        channel: channelOf(asset),
        hasGps: asset.hasGps,
        distanceM: asset.distanceM,
        maxSpeedMps: asset.maxSpeedMps,
        hasPoster: Boolean(asset.posterStorageKey),
        hasPlayback: Boolean(asset.playbackStorageKey),
        failedSteps: asset.status === "ready" ? failedSteps(asset) : [],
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
    const overlay = readOverlay(body.overlay) ?? overlayRecord(asset.overlay);
    const startSec = Math.max(0, numberField(body, "startSec") ?? 0);
    const endSec = numberField(body, "endSec");
    const duration = asset.durationSec;
    const full = endSec == null || (duration != null && startSec <= 0.05 && endSec >= duration - 0.05);
    if (!full && (endSec == null || endSec - startSec < 0.2)) return jsonError(c, 400, "invalid_range");
    overlay.trimStartSec = full ? 0 : startSec;
    overlay.trimEndSec = full ? null : endSec;
    const now = deps.now().toISOString();
    for (const member of await channelGroup(deps, asset)) {
        await deps.store.updateAsset(member.id, { reviewStatus: "approved", description, overlay }, now);
    }
    if (Object.hasOwn(body, "keywords"))
        await deps.store.replaceTags(asset.userId, asset.id, stringList(body.keywords));
    for (const playlistId of stringList(body.playlistIds)) {
        if (uuidOrNull(playlistId)) await deps.store.addCollectionAsset(asset.userId, playlistId, asset.id);
    }
    const saved = await deps.store.getAsset(asset.userId, asset.id);
    return c.json({ asset: saved ? presentAsset(saved) : null });
}

/** Stores or clears the visible cut on every camera of the capture. The file stays whole. */
async function updateTrim(c: Context, deps: Deps): Promise<Response> {
    const asset = await deps.store.getAsset(userId(c), c.req.param("id") ?? "");
    if (!asset) return jsonError(c, 404, "not_found");
    const body = await readBody(c);
    const now = deps.now().toISOString();
    const clear = body.clear === true;
    const startSec = Math.max(0, numberField(body, "startSec") ?? 0);
    const endSec = numberField(body, "endSec");
    if (!clear && (endSec == null || endSec - startSec < 0.2)) return jsonError(c, 400, "invalid_range");
    const group = await channelGroup(deps, asset);
    for (const member of group) {
        if (member.kind !== "original" && member.id !== asset.id) continue;
        const overlay = overlayRecord(member.overlay);
        overlay.trimStartSec = clear ? 0 : startSec;
        overlay.trimEndSec = clear ? null : endSec;
        await deps.store.updateAsset(member.id, { overlay }, now);
    }
    const saved = await deps.store.getAsset(asset.userId, asset.id);
    return c.json({ asset: saved ? presentAsset(saved) : null });
}

function overlayRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function stringList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 40);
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

function expectedPartSize(upload: { byteSize: number; partSize: number }, partNumber: number): number {
    return Math.min(upload.partSize, upload.byteSize - upload.partSize * (partNumber - 1));
}
