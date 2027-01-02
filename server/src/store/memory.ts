import { isLibraryAsset, isPendingAsset } from "../library-entry.js";
import { correctVehicle, manualRow, planReread, vehicleSightings } from "../plates/rows.js";
import { suppressionOf } from "../plates/suppress.js";
import { buildSummary } from "../summary.js";
import type {
    AssetListQuery,
    AssetRow,
    AutomaticPlateReading,
    GpsPoint,
    PlateReadingRow,
    PlateSuppression,
    CollectionRow,
    FolderRow,
    JobRow,
    NoteRow,
    NotificationRow,
    PasskeyChallengeRow,
    PasskeyRow,
    ProcessingDurations,
    ProcessingStep,
    ProjectRow,
    SessionRow,
    ShareRow,
    Store,
    TripRow,
    UploadBatchRow,
    UploadPartRow,
    UploadRow,
    UserRow,
} from "./types.js";

function idKey(userId: string, assetId: string): string {
    return `${userId}:${assetId}`;
}

export function createMemoryStore(): Store {
    const users: UserRow[] = [];
    const sessions: SessionRow[] = [];
    const passkeys: PasskeyRow[] = [];
    let passkeyChallenges: PasskeyChallengeRow[] = [];
    const emailTokens: {
        id: string;
        userId: string;
        purpose: "verify" | "reset";
        tokenHash: string;
        expiresAt: string;
        usedAt: string | null;
    }[] = [];
    const assets: AssetRow[] = [];
    const tracks = new Map<string, GpsPoint[]>();
    const trackVersions = new Map<string, number>();
    const plateReadings: PlateReadingRow[] = [];
    const plateSuppressions: PlateSuppression[] = [];
    const plateVersions = new Map<string, number>();
    const analyses = new Map<string, NonNullable<Awaited<ReturnType<Store["videoAnalysis"]>>>>();
    const distances = new Map<string, { version: number; analysis: Awaited<ReturnType<Store["followingDistance"]>> }>();
    const settings = new Map<string, Record<string, string>>();
    const instanceSettings = new Map<string, string>();
    const uploads: UploadRow[] = [];
    const parts: { uploadId: string; part: UploadPartRow }[] = [];
    const trips: TripRow[] = [];
    const folders: FolderRow[] = [];
    const collections: CollectionRow[] = [];
    const collectionAssets: { collectionId: string; assetId: string }[] = [];
    const favorites = new Set<string>();
    const tags: { id: string; userId: string; name: string }[] = [];
    const assetTags: { assetId: string; tagId: string }[] = [];
    const notes: NoteRow[] = [];
    const projects: ProjectRow[] = [];
    const shares: ShareRow[] = [];
    const jobs: JobRow[] = [];
    const uploadBatches = new Map<string, UploadBatchRow>();
    const notifications: NotificationRow[] = [];

    function visibleAsset(userId: string, id: string): AssetRow | null {
        return assets.find((row) => row.id === id && row.userId === userId && !row.deletedAt) ?? null;
    }

    function assertEmailFree(id: string, email?: string): void {
        if (users.some((row) => row.id !== id && !row.deletedAt && row.email === email)) throw new Error("email_taken");
    }

    return {
        async insertUser(input) {
            assertEmailFree(input.id, input.email);
            if (input.isOperator && users.some((row) => row.isOperator && !row.deletedAt)) {
                throw new Error("setup_done");
            }
            const row: UserRow = {
                id: input.id,
                email: input.email,
                username: input.username,
                isOperator: input.isOperator,
                passwordHash: input.passwordHash,
                displayName: input.displayName,
                emailVerifiedAt: null,
                createdAt: input.createdAt,
                deletedAt: null,
            };
            users.push(row);
            return row;
        },
        async findOperator() {
            return users.find((row) => row.isOperator && !row.deletedAt) ?? null;
        },
        async findUserByEmail(email) {
            return users.find((row) => row.email === email && !row.deletedAt) ?? null;
        },
        async findUserById(id) {
            return users.find((row) => row.id === id && !row.deletedAt) ?? null;
        },
        async updateUser(id, patch) {
            const row = users.find((item) => item.id === id);
            if (!row) return;
            assertEmailFree(id, patch.email);
            Object.assign(row, Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)));
        },
        async deleteUser(id) {
            const index = users.findIndex((item) => item.id === id);
            if (index >= 0) users.splice(index, 1);
            removeWhere(assets, (row) => row.userId === id);
            removeWhere(sessions, (row) => row.userId === id);
            removeWhere(passkeys, (row) => row.userId === id);
            removeWhere(uploads, (row) => row.userId === id);
            removeWhere(trips, (row) => row.userId === id);
            removeWhere(shares, (row) => row.userId === id);
            removeWhere(projects, (row) => row.userId === id);
            removeWhere(jobs, (row) => row.userId === id);
        },
        async insertSession(row) {
            sessions.push(row);
        },
        async findSessionByHash(tokenHash) {
            return sessions.find((row) => row.tokenHash === tokenHash) ?? null;
        },
        async touchSession(id, at) {
            const row = sessions.find((item) => item.id === id);
            if (row) row.lastSeenAt = at;
        },
        async revokeSession(userId, sessionId, at) {
            const row = sessions.find((item) => item.id === sessionId && item.userId === userId && !item.revokedAt);
            if (!row) return false;
            row.revokedAt = at;
            return true;
        },
        async revokeOtherSessions(userId, keepSessionId, at) {
            for (const row of sessions) {
                if (row.userId === userId && row.id !== keepSessionId && !row.revokedAt) row.revokedAt = at;
            }
        },
        async listSessions(userId) {
            return sessions.filter((row) => row.userId === userId && !row.revokedAt);
        },
        async insertPasskey(row) {
            if (passkeys.some((item) => item.id === row.id)) return false;
            passkeys.push(row);
            return true;
        },
        async listPasskeys(userId) {
            return passkeys.filter((row) => row.userId === userId);
        },
        async findPasskey(id) {
            return passkeys.find((row) => row.id === id) ?? null;
        },
        async markPasskeyUsed(id, signCount, at) {
            const row = passkeys.find((item) => item.id === id);
            if (row) Object.assign(row, { signCount, lastUsedAt: at });
        },
        async deletePasskey(userId, id) {
            const index = passkeys.findIndex((row) => row.id === id && row.userId === userId);
            if (index < 0) return false;
            passkeys.splice(index, 1);
            return true;
        },
        async insertPasskeyChallenge(row, now) {
            passkeyChallenges = passkeyChallenges.filter((item) => item.expiresAt > now);
            passkeyChallenges.push(row);
        },
        async takePasskeyChallenge(challengeHash, purpose, now) {
            const row = passkeyChallenges.find(
                (item) => item.challengeHash === challengeHash && item.purpose === purpose,
            );
            if (!row) return null;
            passkeyChallenges = passkeyChallenges.filter((item) => item !== row);
            return row.expiresAt > now ? row : null;
        },
        async insertEmailToken(input) {
            emailTokens.push({ ...input, usedAt: null });
        },
        async takeEmailToken(tokenHash, purpose, now) {
            const row = emailTokens.find(
                (item) => item.tokenHash === tokenHash && item.purpose === purpose && !item.usedAt,
            );
            if (!row || row.expiresAt < now) return null;
            row.usedAt = now;
            return { userId: row.userId };
        },
        async insertAsset(input) {
            const row: AssetRow = {
                id: input.id,
                userId: input.userId,
                folderId: input.folderId ?? null,
                tripId: input.tripId ?? null,
                parentAssetId: input.parentAssetId ?? null,
                kind: input.kind,
                filename: input.filename,
                contentType: input.contentType,
                byteSize: input.byteSize,
                sha256: null,
                storageKey: input.storageKey,
                posterStorageKey: null,
                playbackStorageKey: null,
                playbackByteSize: null,
                status: "uploading",
                error: null,
                durationSec: null,
                width: null,
                height: null,
                recordedAt: null,
                cameraLabel: null,
                channel: null,
                hasGps: false,
                distanceM: null,
                maxSpeedMps: null,
                reviewStatus: "pending",
                description: "",
                overlay: {},
                batchId: input.batchId ?? null,
                visibility: "private",
                createdAt: input.createdAt,
                updatedAt: input.createdAt,
                deletedAt: null,
            };
            assets.push(row);
            return row;
        },
        async listAssets(userId, query) {
            let rows = assets.filter((row) => row.userId === userId && !row.deletedAt);
            if (query.q) {
                const needle = query.q.toLowerCase();
                rows = rows.filter((row) => row.filename.toLowerCase().includes(needle));
            }
            if (query.status) rows = rows.filter((row) => row.status === query.status);
            if (query.folderId) rows = rows.filter((row) => row.folderId === query.folderId);
            if (query.tripId) rows = rows.filter((row) => row.tripId === query.tripId);
            if (query.channel) rows = rows.filter((row) => row.channel === query.channel);
            if (query.review) rows = rows.filter((row) => row.reviewStatus === query.review);
            if (query.kind) rows = rows.filter((row) => row.kind === query.kind);
            if (query.surface === "library") rows = rows.filter((row) => isLibraryAsset(row, assets));
            if (query.surface === "pending") rows = rows.filter(isPendingAsset);
            if (query.favorite) rows = rows.filter((row) => favorites.has(idKey(userId, row.id)));
            if (query.collectionId) {
                const ids = new Set(
                    collectionAssets
                        .filter((item) => item.collectionId === query.collectionId)
                        .map((item) => item.assetId),
                );
                rows = rows.filter((row) => ids.has(row.id));
            }
            const sort = query.sort ?? "created";
            const dir = query.order === "asc" ? 1 : -1;
            rows.sort((a, b) => {
                if (sort === "recorded") {
                    const leftMissing = !a.recordedAt;
                    const rightMissing = !b.recordedAt;
                    if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
                }
                const left = sortValue(a, sort);
                const right = sortValue(b, sort);
                if (left < right) return -1 * dir;
                if (left > right) return 1 * dir;
                return 0;
            });
            return rows;
        },
        async getAsset(userId, id) {
            return visibleAsset(userId, id);
        },
        async getAssetById(id) {
            return assets.find((row) => row.id === id && !row.deletedAt) ?? null;
        },
        async findOriginalBySha256(userId, sha256, exceptAssetId) {
            return (
                assets.find(
                    (row) =>
                        row.userId === userId &&
                        row.id !== exceptAssetId &&
                        !row.deletedAt &&
                        row.kind === "original" &&
                        row.sha256 === sha256 &&
                        (row.status === "processing" || row.status === "ready"),
                ) ?? null
            );
        },
        async updateAsset(id, patch, at) {
            const row = assets.find((item) => item.id === id);
            if (!row) return;
            const clean = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
            Object.assign(row, clean, { id: row.id, userId: row.userId, updatedAt: at });
        },
        async softDeleteAsset(userId, id, at) {
            const row = visibleAsset(userId, id);
            if (!row) return null;
            row.deletedAt = at;
            row.updatedAt = at;
            return row;
        },
        async usageBytes(userId) {
            return assets
                .filter((row) => row.userId === userId && !row.deletedAt && row.status !== "failed")
                .reduce((sum, row) => sum + row.byteSize, 0);
        },
        async storageKeysForUser(userId) {
            const keys: string[] = [];
            for (const row of assets) {
                if (row.userId !== userId) continue;
                keys.push(row.storageKey);
                if (row.posterStorageKey) keys.push(row.posterStorageKey);
                if (row.playbackStorageKey) keys.push(row.playbackStorageKey);
            }
            return keys;
        },
        async insertUpload(row) {
            uploads.push(row);
        },
        async getUpload(userId, id) {
            return uploads.find((row) => row.id === id && row.userId === userId) ?? null;
        },
        async listOpenUploads(userId, now) {
            return uploads.filter((row) => row.userId === userId && row.status === "open" && row.expiresAt > now);
        },
        async savePart(uploadId, part) {
            const index = parts.findIndex(
                (item) => item.uploadId === uploadId && item.part.partNumber === part.partNumber,
            );
            if (index >= 0) parts[index] = { uploadId, part };
            else parts.push({ uploadId, part });
        },
        async listParts(uploadId) {
            return parts
                .filter((item) => item.uploadId === uploadId)
                .map((item) => item.part)
                .sort((a, b) => a.partNumber - b.partNumber);
        },
        async markUpload(id, status, at) {
            const row = uploads.find((item) => item.id === id);
            if (!row) return;
            row.status = status;
            if (status === "completed") row.completedAt = at;
        },
        async commitUpload(userId, uploadId, at, sha256) {
            const upload = uploads.find((row) => row.id === uploadId && row.userId === userId);
            if (!upload || upload.status === "aborted") return null;
            const asset = assets.find((row) => row.id === upload.assetId && row.userId === userId && !row.deletedAt);
            if (!asset) return null;
            if (upload.status === "open") {
                if (sha256) {
                    const isTaken = assets.some(
                        (row) =>
                            row.userId === userId &&
                            row.id !== asset.id &&
                            !row.deletedAt &&
                            row.kind === "original" &&
                            row.sha256 === sha256 &&
                            (row.status === "processing" || row.status === "ready"),
                    );
                    if (isTaken) return "duplicate";
                    asset.sha256 = sha256;
                }
                upload.status = "completed";
                upload.completedAt = at;
                asset.status = "processing";
                asset.updatedAt = at;
                const active = jobs.some(
                    (job) =>
                        job.assetId === asset.id &&
                        job.kind === "ingest" &&
                        (job.status === "queued" || job.status === "running"),
                );
                if (!active) {
                    jobs.push({
                        id: crypto.randomUUID(),
                        userId,
                        assetId: asset.id,
                        kind: "ingest",
                        status: "queued",
                        attempts: 0,
                        maxAttempts: 5,
                        runAfter: at,
                        lockedAt: null,
                        lockedBy: null,
                        lastError: null,
                    });
                }
            }
            return asset;
        },
        async abortUpload(userId, uploadId, at) {
            const upload = uploads.find((row) => row.id === uploadId && row.userId === userId);
            if (!upload) return null;
            if (upload.status === "open") upload.status = "aborted";
            const asset = assets.find((row) => row.id === upload.assetId && row.userId === userId);
            if (asset && asset.status === "uploading") {
                asset.status = "failed";
                asset.error = "aborted";
                asset.deletedAt = at;
                asset.updatedAt = at;
            }
            return upload;
        },
        async listExpiredUploads(now) {
            return uploads.filter((row) => row.status === "open" && row.expiresAt <= now);
        },
        async insertTrip(row) {
            trips.push(row);
        },
        async listTrips(userId) {
            return trips.filter((row) => row.userId === userId && !row.deletedAt);
        },
        async getTrip(userId, id) {
            return trips.find((row) => row.id === id && row.userId === userId && !row.deletedAt) ?? null;
        },
        async updateTrip(userId, id, patch, at) {
            const row = trips.find((item) => item.id === id && item.userId === userId && !item.deletedAt);
            if (!row) return null;
            const clean = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
            Object.assign(row, clean, { id: row.id, userId: row.userId, updatedAt: at });
            return row;
        },
        async softDeleteTrip(userId, id, at) {
            const row = trips.find((item) => item.id === id && item.userId === userId && !item.deletedAt);
            if (!row) return false;
            row.deletedAt = at;
            row.updatedAt = at;
            return true;
        },
        async insertFolder(row) {
            folders.push(row);
        },
        async listFolders(userId) {
            return folders.filter((row) => row.userId === userId);
        },
        async deleteFolder(userId, id) {
            const index = folders.findIndex((row) => row.id === id && row.userId === userId);
            if (index < 0) return false;
            folders.splice(index, 1);
            return true;
        },
        async insertCollection(row) {
            collections.push({ ...row, visibility: row.visibility ?? "private" });
        },
        async listCollections(userId) {
            return collections.filter((row) => row.userId === userId);
        },
        async getCollection(userId, id) {
            return collections.find((row) => row.id === id && row.userId === userId) ?? null;
        },
        async getCollectionById(id) {
            return collections.find((row) => row.id === id) ?? null;
        },
        async updateCollection(userId, id, patch) {
            const row = collections.find((item) => item.id === id && item.userId === userId);
            if (!row) return null;
            if (patch.name !== undefined) row.name = patch.name;
            if (patch.visibility !== undefined) row.visibility = patch.visibility;
            return row;
        },
        async deleteCollection(userId, id) {
            const index = collections.findIndex((row) => row.id === id && row.userId === userId);
            if (index < 0) return false;
            collections.splice(index, 1);
            removeWhere(collectionAssets, (item) => item.collectionId === id);
            return true;
        },
        async listCollectionIdsForAsset(userId, assetId) {
            if (!visibleAsset(userId, assetId)) return [];
            const owned = new Set(collections.filter((row) => row.userId === userId).map((row) => row.id));
            return collectionAssets
                .filter((item) => item.assetId === assetId && owned.has(item.collectionId))
                .map((item) => item.collectionId);
        },
        async listCollectionAssetIds(collectionId) {
            return collectionAssets.filter((item) => item.collectionId === collectionId).map((item) => item.assetId);
        },
        async listPublicGalleryAssets() {
            return assets
                .filter(
                    (row) =>
                        !row.deletedAt &&
                        row.visibility === "public" &&
                        row.status === "ready" &&
                        row.reviewStatus === "approved" &&
                        row.contentType.startsWith("video/"),
                )
                .sort((a, b) => String(b.recordedAt ?? b.createdAt).localeCompare(String(a.recordedAt ?? a.createdAt)))
                .slice(0, 500);
        },
        async listPublicPlaylists() {
            return collections
                .filter((row) => row.visibility === "public")
                .sort((a, b) => a.name.localeCompare(b.name))
                .slice(0, 500);
        },
        async listPublicPlaylistAssets(collectionId) {
            const ids = new Set(
                collectionAssets.filter((item) => item.collectionId === collectionId).map((item) => item.assetId),
            );
            return assets
                .filter(
                    (row) =>
                        ids.has(row.id) &&
                        !row.deletedAt &&
                        row.status === "ready" &&
                        row.reviewStatus === "approved" &&
                        row.contentType.startsWith("video/") &&
                        (row.visibility === "public" || row.visibility === "unlisted"),
                )
                .sort((a, b) => String(b.recordedAt ?? b.createdAt).localeCompare(String(a.recordedAt ?? a.createdAt)))
                .slice(0, 500);
        },
        async addCollectionAsset(userId, collectionId, assetId) {
            const collection = collections.find((row) => row.id === collectionId && row.userId === userId);
            if (!collection || !visibleAsset(userId, assetId)) return false;
            if (!collectionAssets.some((item) => item.collectionId === collectionId && item.assetId === assetId)) {
                collectionAssets.push({ collectionId, assetId });
            }
            return true;
        },
        async removeCollectionAsset(userId, collectionId, assetId) {
            const collection = collections.find((row) => row.id === collectionId && row.userId === userId);
            if (!collection) return false;
            const index = collectionAssets.findIndex(
                (item) => item.collectionId === collectionId && item.assetId === assetId,
            );
            if (index < 0) return false;
            collectionAssets.splice(index, 1);
            return true;
        },
        async setFavorite(userId, assetId, on, _at) {
            if (!visibleAsset(userId, assetId)) return false;
            const key = idKey(userId, assetId);
            if (on) favorites.add(key);
            else favorites.delete(key);
            return true;
        },
        async replaceTags(userId, assetId, names) {
            if (!visibleAsset(userId, assetId)) return [];
            assetTags.splice(0, assetTags.length, ...assetTags.filter((item) => item.assetId !== assetId));
            const clean = [...new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
            for (const name of clean) {
                let tag = tags.find((item) => item.userId === userId && item.name === name);
                if (!tag) {
                    tag = { id: crypto.randomUUID(), userId, name };
                    tags.push(tag);
                }
                assetTags.push({ assetId, tagId: tag.id });
            }
            return clean;
        },
        async tagsForAsset(userId, assetId) {
            const ids = new Set(assetTags.filter((item) => item.assetId === assetId).map((item) => item.tagId));
            return tags.filter((tag) => tag.userId === userId && ids.has(tag.id)).map((tag) => tag.name);
        },
        async insertNote(row) {
            notes.push(row);
        },
        async listNotes(userId, filter) {
            return notes.filter((row) => {
                if (row.userId !== userId) return false;
                if (filter.assetId && row.assetId !== filter.assetId) return false;
                if (filter.tripId && row.tripId !== filter.tripId) return false;
                return true;
            });
        },
        async updateNote(userId, id, body, at) {
            const row = notes.find((item) => item.id === id && item.userId === userId);
            if (!row) return null;
            row.body = body;
            row.updatedAt = at;
            return row;
        },
        async deleteNote(userId, id) {
            const index = notes.findIndex((row) => row.id === id && row.userId === userId);
            if (index < 0) return false;
            notes.splice(index, 1);
            return true;
        },
        async insertProject(row) {
            projects.push({ ...row, assetIds: [...row.assetIds] });
        },
        async listProjects(userId) {
            return projects.filter((row) => row.userId === userId && !row.deletedAt);
        },
        async getProject(userId, id) {
            return projects.find((row) => row.id === id && row.userId === userId && !row.deletedAt) ?? null;
        },
        async updateProject(userId, id, patch, at) {
            const row = projects.find((item) => item.id === id && item.userId === userId && !item.deletedAt);
            if (!row) return null;
            if (patch.title !== undefined) row.title = patch.title;
            if (patch.state !== undefined) row.state = patch.state;
            if (patch.assetIds !== undefined) row.assetIds = [...patch.assetIds];
            if (patch.tripId !== undefined) row.tripId = patch.tripId;
            row.updatedAt = at;
            return row;
        },
        async softDeleteProject(userId, id, at) {
            const row = projects.find((item) => item.id === id && item.userId === userId && !item.deletedAt);
            if (!row) return false;
            row.deletedAt = at;
            return true;
        },
        async insertShare(row) {
            shares.push(row);
        },
        async listShares(userId) {
            return shares.filter((row) => row.userId === userId);
        },
        async findShareByHash(tokenHash) {
            return shares.find((row) => row.tokenHash === tokenHash) ?? null;
        },
        async revokeShare(userId, id, at) {
            const row = shares.find((item) => item.id === id && item.userId === userId && !item.revokedAt);
            if (!row) return false;
            row.revokedAt = at;
            return true;
        },
        async upsertGpsSummary(input) {
            const asset = assets.find((row) => row.id === input.assetId && row.userId === input.userId);
            if (!asset) return;
            asset.hasGps = input.pointCount > 0;
            asset.distanceM = input.distanceM;
            asset.maxSpeedMps = input.maxSpeedMps;
            if (input.points) tracks.set(input.assetId, input.points);
            else if (!tracks.has(input.assetId)) tracks.set(input.assetId, []);
            trackVersions.set(input.assetId, input.telemetryVersion ?? 0);
        },
        async gpsPoints(assetId) {
            return tracks.get(assetId) ?? [];
        },
        async listPlateReadings(userId, assetId) {
            if (!visibleAsset(userId, assetId)) return [];
            return plateReadings.filter((row) => row.userId === userId && row.assetId === assetId).map(cloneReading);
        },
        async listOwnerPlateReadings(userId) {
            const visible = new Set(
                assets
                    .filter((row) => row.userId === userId && !row.deletedAt && row.status !== "processing")
                    .map((row) => row.id),
            );
            return plateReadings.filter((row) => row.userId === userId && visible.has(row.assetId)).map(cloneReading);
        },
        async replaceAutomaticPlateReadings(userId, assetId, readings, version, at) {
            const asset = assets.find((row) => row.id === assetId && row.userId === userId);
            if (!asset) return;
            const suppressions = plateSuppressions.filter((row) => row.userId === userId && row.assetId === assetId);
            mergeAutomaticReadings(plateReadings, userId, assetId, readings, at, suppressions);
            plateVersions.set(assetId, version);
        },
        async correctPlateReading(userId, readingId, patch, at) {
            const row = plateReadings.find((item) => item.id === readingId && item.userId === userId);
            if (!row || !visibleAsset(userId, row.assetId)) return null;
            for (const next of correctVehicle(row, plateReadings, patch, at)) {
                const target = plateReadings.find((item) => item.id === next.id);
                if (target) Object.assign(target, next);
            }
            return cloneReading(row);
        },
        async deletePlateReading(userId, assetId, readingId, at) {
            const row = plateReadings.find(
                (item) => item.id === readingId && item.userId === userId && item.assetId === assetId,
            );
            if (!row || !visibleAsset(userId, assetId)) return [];
            const doomed = vehicleSightings(row, plateReadings);
            plateSuppressions.push(...doomed.map((item) => suppressionOf(item, at)));
            const ids = doomed.map((item) => item.id);
            removeWhere(plateReadings, (item) => ids.includes(item.id));
            return ids;
        },
        async insertManualPlateReading(userId, assetId, reading, at) {
            if (!visibleAsset(userId, assetId)) return null;
            const row = manualRow(userId, assetId, reading, at);
            plateReadings.push(row);
            return cloneReading(row);
        },
        async listVideosNeedingPlates(platesVersion) {
            return assets.filter(
                (row) =>
                    !row.deletedAt &&
                    row.status === "ready" &&
                    row.contentType.startsWith("video/") &&
                    (row.kind === "original" || row.kind === "export") &&
                    (plateVersions.get(row.id) ?? 0) < platesVersion,
            );
        },
        async putFollowingDistance(userId, assetId, analysis, version) {
            if (!visibleAsset(userId, assetId)) return;
            distances.set(assetId, { version, analysis: structuredClone(analysis) });
        },
        async followingDistance(userId, assetId) {
            const stored = visibleAsset(userId, assetId) ? distances.get(assetId) : undefined;
            return stored ? structuredClone(stored.analysis) : { segments: [], vehicles: [] };
        },
        async listVideosNeedingDistance(frontVersion, rearVersion = frontVersion) {
            return assets.filter((row) => {
                if (
                    row.deletedAt ||
                    row.status !== "ready" ||
                    !row.contentType.startsWith("video/") ||
                    row.kind !== "original"
                ) {
                    return false;
                }
                const stored = distances.get(row.id);
                const needed = stored?.analysis.facing === "rear" ? rearVersion : frontVersion;
                return (stored?.version ?? 0) < needed;
            });
        },
        async putVideoAnalysis(userId, assetId, stored) {
            if (!visibleAsset(userId, assetId)) return false;
            if (stored.origin === "auto" && analyses.get(assetId)?.origin === "import") return false;
            analyses.set(assetId, structuredClone(stored));
            return true;
        },
        async videoAnalysis(userId, assetId) {
            const stored = visibleAsset(userId, assetId) ? analyses.get(assetId) : undefined;
            return stored ? structuredClone(stored) : null;
        },
        async deleteVideoAnalysis(userId, assetId) {
            return visibleAsset(userId, assetId) ? analyses.delete(assetId) : false;
        },
        async listVideosNeedingAnalysis(version) {
            return assets.filter((row) => {
                const stored = analyses.get(row.id);
                return (
                    !row.deletedAt &&
                    row.status === "ready" &&
                    row.contentType.startsWith("video/") &&
                    row.kind === "original" &&
                    stored?.origin !== "import" &&
                    (stored?.version ?? 0) < version
                );
            });
        },
        async listVideosNeedingOverlayGps(jobKind, version) {
            const examined = new Set(
                jobs
                    .filter(
                        (job) =>
                            job.kind === jobKind &&
                            typeof job.payload === "object" &&
                            job.payload !== null &&
                            "version" in job.payload &&
                            Number(job.payload.version) >= version,
                    )
                    .map((job) => job.assetId),
            );
            const needs = assets.filter(
                (row) =>
                    !row.deletedAt &&
                    row.status === "ready" &&
                    row.contentType.startsWith("video/") &&
                    (row.kind === "original" || row.kind === "export") &&
                    !row.hasGps &&
                    (row.durationSec ?? 0) > 0 &&
                    tracks.get(row.id)?.length === 0 &&
                    !examined.has(row.id),
            );
            return [
                ...needs.filter((row) => row.kind === "original"),
                ...needs.filter((row) => row.kind !== "original"),
            ];
        },
        async listVideosWithoutPlayback(jobKind) {
            return assets.filter(
                (row) =>
                    !row.deletedAt &&
                    row.status === "ready" &&
                    row.contentType.startsWith("video/") &&
                    !row.playbackStorageKey &&
                    !jobs.some(
                        (job) =>
                            job.assetId === row.id &&
                            job.kind === jobKind &&
                            (job.status === "queued" || job.status === "running"),
                    ),
            );
        },
        async listVideosNeedingGps(telemetryVersion) {
            const needs = assets.filter((row) => {
                if (row.deletedAt || row.status !== "ready" || !row.contentType.startsWith("video/")) return false;
                if (!tracks.has(row.id)) return true;
                return (
                    (row.kind === "original" || row.kind === "export") &&
                    (trackVersions.get(row.id) ?? 0) < telemetryVersion
                );
            });
            return [
                ...needs.filter((row) => row.kind === "original"),
                ...needs.filter((row) => row.kind !== "original"),
            ];
        },
        async listVideosMissingPoster() {
            return assets.filter(
                (row) =>
                    !row.deletedAt &&
                    row.status === "ready" &&
                    row.contentType.startsWith("video/") &&
                    !row.posterStorageKey,
            );
        },
        async listVideosMissingRecordedAt() {
            return assets.filter((row) => !row.deletedAt && row.contentType.startsWith("video/") && !row.recordedAt);
        },
        async listVideosMissingChannel() {
            return assets.filter((row) => !row.deletedAt && row.contentType.startsWith("video/") && !row.channel);
        },
        async listOriginalVideos(userId) {
            return assets.filter(
                (row) =>
                    row.userId === userId &&
                    !row.deletedAt &&
                    row.kind === "original" &&
                    row.status !== "uploading" &&
                    row.contentType.startsWith("video/"),
            );
        },
        async listApprovedTracks(userId) {
            return assets
                .filter((row) => row.userId === userId && isLibraryAsset(row, assets))
                .map((row) => ({ assetId: row.id, filename: row.filename, points: tracks.get(row.id) ?? [] }))
                .filter((row) => row.points.length > 0);
        },
        async assetsInBatch(userId, batchId) {
            return assets.filter((row) => row.userId === userId && row.batchId === batchId && !row.deletedAt);
        },
        async takeAssetTree(userId, id) {
            const asset = assets.find((row) => row.id === id && row.userId === userId && !row.deletedAt);
            if (!asset) return [];
            const parent = asset.parentAssetId
                ? assets.find((row) => row.id === asset.parentAssetId && row.userId === userId && !row.deletedAt)
                : null;
            const root = parent ?? asset;
            const doomed = assets.filter(
                (row) =>
                    row.userId === userId &&
                    !row.deletedAt &&
                    (row.id === root.id ||
                        row.parentAssetId === root.id ||
                        (root.batchId != null && row.batchId === root.batchId && row.kind === "sidecar")),
            );
            const ids = new Set(doomed.map((row) => row.id));
            for (let i = assets.length - 1; i >= 0; i -= 1) {
                const row = assets[i];
                if (row && ids.has(row.id)) assets.splice(i, 1);
            }
            for (const row of doomed) {
                tracks.delete(row.id);
                plateVersions.delete(row.id);
                distances.delete(row.id);
                analyses.delete(row.id);
            }
            removeWhere(plateReadings, (row) => ids.has(row.assetId));
            removeWhere(plateSuppressions, (row) => ids.has(row.assetId));
            return doomed.map((row) => ({ ...row }));
        },
        async getSettings(userId) {
            return { ...(settings.get(userId) ?? {}) };
        },
        async putSettings(userId, document) {
            settings.set(userId, { ...document });
        },
        async getInstanceSetting(key) {
            return instanceSettings.get(key) ?? null;
        },
        async putInstanceSetting(key, value) {
            instanceSettings.set(key, value);
        },
        async enqueueJob(row) {
            if (
                jobs.some(
                    (item) =>
                        item.assetId === row.assetId &&
                        item.kind === row.kind &&
                        (item.status === "queued" || item.status === "running"),
                )
            ) {
                return false;
            }
            jobs.push(row);
            return true;
        },
        async claimJob(workerId, now) {
            const order = (item: JobRow): number =>
                ({ "overlay-gps": 0, playback: 0, plates: 1, distance: 2, analysis: 3 })[item.kind] ?? -1;
            const rank = (item: JobRow): { tier: number; since: string } => {
                if (order(item) < 0) return { tier: 0, since: "" };
                const asset = assets.find((candidate) => candidate.id === item.assetId);
                return asset?.status === "processing" ? { tier: 1, since: asset.createdAt } : { tier: 2, since: "" };
            };
            const row = jobs
                .filter((item) => item.status === "queued" && item.runAfter <= now)
                .sort((a, b) => {
                    const left = rank(a);
                    const right = rank(b);
                    return (
                        left.tier - right.tier ||
                        left.since.localeCompare(right.since) ||
                        order(a) - order(b) ||
                        a.runAfter.localeCompare(b.runAfter)
                    );
                })[0];
            if (!row) return null;
            row.status = "running";
            row.attempts += 1;
            row.lockedAt = now;
            row.lockedBy = workerId;
            return row;
        },
        async finishJob(id, _at, workerId) {
            const row = jobs.find((item) => item.id === id);
            if (!row) return;
            if (workerId != null && (row.status !== "running" || row.lockedBy !== workerId)) return;
            row.status = "succeeded";
            row.lockedAt = null;
            row.lockedBy = null;
        },
        async touchJob(id, workerId, at) {
            const row = jobs.find((item) => item.id === id);
            if (row == null || row.status !== "running" || row.lockedBy !== workerId) return;
            row.lockedAt = at;
        },
        async failJob(id, error, at, retryAt, workerId) {
            const row = jobs.find((item) => item.id === id);
            if (!row) return;
            if (workerId != null && (row.status !== "running" || row.lockedBy !== workerId)) return;
            row.lastError = error;
            if (retryAt && row.attempts < row.maxAttempts) {
                row.status = "queued";
                row.runAfter = retryAt;
                row.lockedAt = null;
                row.lockedBy = null;
            } else {
                row.status = "failed";
                row.lockedAt = null;
                row.lockedBy = null;
            }
            void at;
        },
        async requeueStaleJobs(now, staleBefore) {
            let count = 0;
            for (const row of jobs) {
                if (row.status === "running" && row.lockedAt && row.lockedAt <= staleBefore) {
                    row.status = "queued";
                    row.runAfter = now;
                    row.lockedAt = null;
                    row.lockedBy = null;
                    count += 1;
                }
            }
            return count;
        },
        async requeueWorkerJobs(workerId, now) {
            let count = 0;
            for (const row of jobs) {
                if (row.status === "running" && row.lockedBy === workerId) {
                    row.status = "queued";
                    row.runAfter = now;
                    row.lockedAt = null;
                    row.lockedBy = null;
                    count += 1;
                }
            }
            return count;
        },
        async listJobsForAssets(assetIds) {
            const ids = new Set(assetIds);
            return jobs.filter((row) => ids.has(row.assetId)).map((row) => ({ ...row }));
        },
        async listProcessingAssets(userId) {
            return assets
                .filter(
                    (row) =>
                        !row.deletedAt &&
                        row.status === "processing" &&
                        (userId === undefined || row.userId === userId),
                )
                .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
                .map((row) => ({ ...row }));
        },
        async setProcessingSteps(id, steps, mode, durations = {}) {
            const row = assets.find((item) => item.id === id);
            if (!row) return;
            const before = row.processingSteps;
            if (mode === "merge" && !before) return;
            if (mode === "replace" && !steps) {
                row.processingSteps = null;
                row.processingDurations = null;
                return;
            }
            const kept: ProcessingDurations = {};
            for (const [step, ms] of Object.entries(row.processingDurations ?? {}) as [ProcessingStep, number][]) {
                const isKept = mode === "merge" ? steps?.[step] === undefined : steps?.[step] === before?.[step];
                if (isKept) kept[step] = ms;
            }
            row.processingSteps = mode === "merge" ? { ...before, ...steps } : { ...steps };
            row.processingDurations = { ...kept, ...durations };
        },
        async releaseProcessingAssets(ids, at) {
            const released: AssetRow[] = [];
            for (const row of assets) {
                if (!ids.includes(row.id) || row.deletedAt || row.status !== "processing") continue;
                row.status = row.error != null ? "failed" : "ready";
                row.updatedAt = at;
                released.push({ ...row });
            }
            return released;
        },
        async putUploadBatch(row) {
            const key = idKey(row.userId, row.batchId);
            if (row.expected.length === 0) uploadBatches.delete(key);
            else uploadBatches.set(key, { ...row, expected: [...row.expected] });
        },
        async getUploadBatch(userId, batchId, now) {
            const row = uploadBatches.get(idKey(userId, batchId));
            return row && row.expiresAt > now ? { ...row, expected: [...row.expected] } : null;
        },
        async insertNotification(row) {
            notifications.push(row);
        },
        async listNotifications(userId) {
            return notifications
                .filter((row) => row.userId === userId)
                .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        },
        async markNotificationRead(userId, id, at) {
            const row = notifications.find((item) => item.id === id && item.userId === userId);
            if (!row) return false;
            row.readAt = at;
            return true;
        },
        async summary(userId) {
            const visible = new Set(
                assets
                    .filter((row) => row.userId === userId && !row.deletedAt && row.status !== "processing")
                    .map((row) => row.id),
            );
            return buildSummary({
                assets: assets.filter((row) => row.userId === userId && !row.deletedAt),
                tracks,
                plateReadings: plateReadings.filter((row) => row.userId === userId && visible.has(row.assetId)),
                trips: trips.filter((row) => row.userId === userId && !row.deletedAt).length,
                favorites: [...favorites].filter((key) => key.startsWith(`${userId}:`)).length,
                playlists: collections.filter((row) => row.userId === userId).length,
            });
        },
    };
}

function cloneReading(row: PlateReadingRow): PlateReadingRow {
    return { ...row };
}

function mergeAutomaticReadings(
    rows: PlateReadingRow[],
    userId: string,
    assetId: string,
    readings: AutomaticPlateReading[],
    at: string,
    suppressions: readonly PlateSuppression[],
): void {
    const kept = rows.filter((row) => row.assetId === assetId && row.corrected);
    removeWhere(rows, (row) => row.assetId === assetId && !row.corrected);
    const plan = planReread(userId, assetId, kept, readings, at, suppressions);
    for (const next of plan.updated) {
        const row = kept.find((item) => item.id === next.id);
        if (row) Object.assign(row, next);
    }
    rows.push(...plan.inserted);
}

function removeWhere<T>(rows: T[], pred: (row: T) => boolean): void {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (pred(rows[i] as T)) rows.splice(i, 1);
    }
}

function sortValue(row: AssetRow, sort: NonNullable<AssetListQuery["sort"]>): string | number {
    if (sort === "name") return row.filename.toLowerCase();
    if (sort === "size") return row.byteSize;
    if (sort === "recorded") return row.recordedAt ?? "";
    return row.createdAt;
}
