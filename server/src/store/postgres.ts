import postgres from "postgres";
import type { VehicleAnalysis } from "../following-distance/estimate.js";
import { readSegments, readVehicles } from "../following-distance/segments.js";
import type { AnalysisOrigin, StoredAnalysis } from "../video-analysis/types.js";
import { checkAnalysis, compactFrames } from "../video-analysis/validate.js";
import { pickRegion, storedDetails } from "../plates/details.js";
import { correctVehicle, manualRow, planReread, vehicleSightings } from "../plates/rows.js";
import { suppressionOf } from "../plates/suppress.js";
import type { PlateBoxSample, PlateRegionFields } from "../plates/types.js";
import { buildSummary } from "../summary.js";
import type {
    AssetListQuery,
    AssetRow,
    AutomaticPlateReading,
    CollectionRow,
    JobRow,
    ManualPlateReading,
    PlateCorrection,
    PlateReadingRow,
    PlateSuppression,
    PasskeyChallengeRow,
    PasskeyRow,
    ProcessingDurations,
    ProcessingSteps,
    Store,
    UploadBatchRow,
    UploadRow,
    UserPatch,
} from "./types.js";

type Sql = ReturnType<typeof postgres>;
type PlateSql = Sql | postgres.TransactionSql;

function iso(value: Date | string | null | undefined): string | null {
    if (value == null) return null;
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function num(value: unknown): number | null {
    if (value == null) return null;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function isUnique(err: unknown): boolean {
    return typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505";
}

/** Names the rule a users write broke, or returns the error unchanged. */
function userConflict(err: unknown): unknown {
    if (!isUnique(err)) return err;
    const constraint = (err as { constraint_name?: string }).constraint_name;
    return new Error(constraint === "users_single_operator" ? "setup_done" : "email_taken");
}

function escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

const channelRank = (alias: string): string =>
    `CASE ${alias}.channel WHEN 'front' THEN 0 WHEN 'rear' THEN 1 WHEN 'interior' THEN 2 WHEN 'side' THEN 3 ELSE 50 END`;

/**
 * One library entry per capture, for media_assets aliased `a`: an approved
 * clip, or an approved original nothing was cut from. Clips of one approval
 * share a batch; only its preferred camera counts (same order as
 * capture-groups.ts).
 */
const LIBRARY_ENTRY = `
    a.review_status = 'approved' AND (
        (a.kind = 'export' AND NOT EXISTS (
            SELECT 1 FROM media_assets lead
            WHERE a.batch_id IS NOT NULL AND lead.batch_id = a.batch_id AND lead.kind = 'export'
              AND lead.deleted_at IS NULL AND lead.id <> a.id
              AND (${channelRank("lead")} < ${channelRank("a")}
                   OR (${channelRank("lead")} = ${channelRank("a")} AND lead.filename < a.filename))
        ))
        OR (a.kind = 'original' AND NOT EXISTS (
            SELECT 1 FROM media_assets child
            WHERE child.parent_asset_id = a.id AND child.deleted_at IS NULL
        ))
    )`;

const USER = `
    id,
    email,
    username,
    is_operator AS "isOperator",
    password_hash AS "passwordHash",
    display_name AS "displayName",
    email_verified_at AS "emailVerifiedAt",
    created_at AS "createdAt",
    deleted_at AS "deletedAt"
`;

const ASSET = `
    id,
    user_id AS "userId",
    folder_id AS "folderId",
    trip_id AS "tripId",
    parent_asset_id AS "parentAssetId",
    kind,
    filename,
    content_type AS "contentType",
    byte_size AS "byteSize",
    sha256,
    storage_key AS "storageKey",
    poster_storage_key AS "posterStorageKey",
    playback_storage_key AS "playbackStorageKey",
    playback_byte_size AS "playbackByteSize",
    status,
    error,
    processing_steps AS "processingSteps",
    processing_durations AS "processingDurations",
    duration_sec AS "durationSec",
    width,
    height,
    recorded_at AS "recordedAt",
    camera_label AS "cameraLabel",
    channel,
    has_gps AS "hasGps",
    distance_m AS "distanceM",
    max_speed_mps AS "maxSpeedMps",
    review_status AS "reviewStatus",
    description,
    overlay,
    batch_id AS "batchId",
    visibility,
    created_at AS "createdAt",
    updated_at AS "updatedAt",
    deleted_at AS "deletedAt"
`;

const JOB = `
    id, user_id AS "userId", asset_id AS "assetId", kind, status, attempts,
    max_attempts AS "maxAttempts", run_after AS "runAfter", locked_at AS "lockedAt",
    locked_by AS "lockedBy", last_error AS "lastError", payload
`;

function asVisibility(value: unknown): AssetRow["visibility"] {
    return value === "public" || value === "unlisted" ? value : "private";
}

function assetOf(row: Record<string, unknown>): AssetRow {
    return {
        id: String(row.id),
        userId: String(row.userId),
        folderId: (row.folderId as string | null) ?? null,
        tripId: (row.tripId as string | null) ?? null,
        parentAssetId: (row.parentAssetId as string | null) ?? null,
        kind: row.kind as AssetRow["kind"],
        filename: String(row.filename),
        contentType: String(row.contentType),
        byteSize: num(row.byteSize) ?? 0,
        sha256: (row.sha256 as string | null) ?? null,
        storageKey: String(row.storageKey),
        posterStorageKey: (row.posterStorageKey as string | null) ?? null,
        playbackStorageKey: (row.playbackStorageKey as string | null) ?? null,
        playbackByteSize: num(row.playbackByteSize),
        status: row.status as AssetRow["status"],
        error: (row.error as string | null) ?? null,
        processingSteps: (row.processingSteps as ProcessingSteps | null) ?? null,
        processingDurations: (row.processingDurations as ProcessingDurations | null) ?? null,
        durationSec: num(row.durationSec),
        width: num(row.width),
        height: num(row.height),
        recordedAt: iso(row.recordedAt as Date | null),
        cameraLabel: (row.cameraLabel as string | null) ?? null,
        channel: (row.channel as string | null) ?? null,
        hasGps: Boolean(row.hasGps),
        distanceM: num(row.distanceM),
        maxSpeedMps: num(row.maxSpeedMps),
        reviewStatus: row.reviewStatus === "approved" ? "approved" : "pending",
        description: typeof row.description === "string" ? row.description : "",
        overlay: row.overlay ?? {},
        batchId: (row.batchId as string | null) ?? null,
        visibility: asVisibility(row.visibility),
        createdAt: iso(row.createdAt as Date) ?? "",
        updatedAt: iso(row.updatedAt as Date) ?? "",
        deletedAt: iso(row.deletedAt as Date | null),
    };
}

function uploadOf(row: Record<string, unknown>): UploadRow {
    return {
        id: String(row.id),
        userId: String(row.userId),
        assetId: String(row.assetId),
        s3UploadId: String(row.s3UploadId),
        partSize: num(row.partSize) ?? 0,
        byteSize: num(row.byteSize) ?? 0,
        status: row.status as UploadRow["status"],
        createdAt: iso(row.createdAt as Date) ?? "",
        expiresAt: iso(row.expiresAt as Date) ?? "",
        completedAt: iso(row.completedAt as Date | null),
    };
}

function collectionOf(row: Record<string, unknown>): CollectionRow {
    return {
        id: String(row.id),
        userId: String(row.userId),
        name: String(row.name),
        visibility: asVisibility(row.visibility),
        createdAt: iso(row.createdAt as Date) ?? "",
    };
}

export function createPostgresStore(databaseUrl: string): Store {
    const sql = postgres(databaseUrl, { max: 10 });
    return new PostgresStore(sql);
}

class PostgresStore implements Store {
    constructor(private readonly sql: Sql) {}

    async insertUser(input: Parameters<Store["insertUser"]>[0]) {
        try {
            const rows = await this.sql<Record<string, unknown>[]>`
                INSERT INTO users (id, email, username, is_operator, password_hash, display_name, created_at, updated_at)
                VALUES (${input.id}, ${input.email}, ${input.username}, ${input.isOperator}, ${input.passwordHash}, ${input.displayName}, ${input.createdAt}, ${input.createdAt})
                RETURNING ${this.sql.unsafe(USER)}`;
            return userOf(rows[0]!);
        } catch (err) {
            throw userConflict(err);
        }
    }

    async findOperator() {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(USER)}
            FROM users WHERE is_operator AND deleted_at IS NULL`;
        return rows[0] ? userOf(rows[0]) : null;
    }

    async findUserByEmail(email: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(USER)}
            FROM users WHERE email = ${email} AND deleted_at IS NULL`;
        return rows[0] ? userOf(rows[0]) : null;
    }

    async findUserById(id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(USER)}
            FROM users WHERE id = ${id} AND deleted_at IS NULL`;
        return rows[0] ? userOf(rows[0]) : null;
    }

    async updateUser(id: string, patch: UserPatch) {
        try {
            await this.sql`
                UPDATE users SET
                    email = COALESCE(${patch.email ?? null}, email),
                    username = COALESCE(${patch.username ?? null}, username),
                    display_name = COALESCE(${patch.displayName ?? null}, display_name),
                    password_hash = COALESCE(${patch.passwordHash ?? null}, password_hash),
                    updated_at = now()
                WHERE id = ${id}`;
        } catch (err) {
            throw userConflict(err);
        }
    }

    async deleteUser(id: string) {
        await this.sql`DELETE FROM users WHERE id = ${id}`;
    }

    async insertSession(row: Parameters<Store["insertSession"]>[0]) {
        await this.sql`
            INSERT INTO sessions (id, user_id, token_hash, user_agent, ip, created_at, last_seen_at, expires_at)
            VALUES (${row.id}, ${row.userId}, ${row.tokenHash}, ${row.userAgent}, ${row.ip}, ${row.createdAt}, ${row.lastSeenAt}, ${row.expiresAt})`;
    }

    async findSessionByHash(tokenHash: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", token_hash AS "tokenHash", user_agent AS "userAgent", ip,
                created_at AS "createdAt", last_seen_at AS "lastSeenAt", expires_at AS "expiresAt", revoked_at AS "revokedAt"
            FROM sessions WHERE token_hash = ${tokenHash}`;
        const row = rows[0];
        if (!row) return null;
        return {
            id: String(row.id),
            userId: String(row.userId),
            tokenHash: String(row.tokenHash),
            userAgent: (row.userAgent as string | null) ?? null,
            ip: (row.ip as string | null) ?? null,
            createdAt: iso(row.createdAt as Date) ?? "",
            lastSeenAt: iso(row.lastSeenAt as Date) ?? "",
            expiresAt: iso(row.expiresAt as Date) ?? "",
            revokedAt: iso(row.revokedAt as Date | null),
        };
    }

    async touchSession(id: string, at: string) {
        await this.sql`UPDATE sessions SET last_seen_at = ${at} WHERE id = ${id}`;
    }

    async revokeSession(userId: string, sessionId: string, at: string) {
        const rows = await this.sql`
            UPDATE sessions SET revoked_at = ${at}
            WHERE id = ${sessionId} AND user_id = ${userId} AND revoked_at IS NULL
            RETURNING id`;
        return rows.length > 0;
    }

    async revokeOtherSessions(userId: string, keepSessionId: string, at: string) {
        await this.sql`
            UPDATE sessions SET revoked_at = ${at}
            WHERE user_id = ${userId} AND id <> ${keepSessionId} AND revoked_at IS NULL`;
    }

    async listSessions(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", token_hash AS "tokenHash", user_agent AS "userAgent", ip,
                created_at AS "createdAt", last_seen_at AS "lastSeenAt", expires_at AS "expiresAt", revoked_at AS "revokedAt"
            FROM sessions WHERE user_id = ${userId} AND revoked_at IS NULL ORDER BY created_at DESC`;
        return rows.map((row) => ({
            id: String(row.id),
            userId: String(row.userId),
            tokenHash: String(row.tokenHash),
            userAgent: (row.userAgent as string | null) ?? null,
            ip: (row.ip as string | null) ?? null,
            createdAt: iso(row.createdAt as Date) ?? "",
            lastSeenAt: iso(row.lastSeenAt as Date) ?? "",
            expiresAt: iso(row.expiresAt as Date) ?? "",
            revokedAt: null,
        }));
    }

    async insertPasskey(row: PasskeyRow) {
        const rows = await this.sql`
            INSERT INTO passkeys (id, user_id, name, public_key, algorithm, sign_count, transports, created_at)
            VALUES (${row.id}, ${row.userId}, ${row.name}, ${Buffer.from(row.publicKey)}, ${row.algorithm},
                ${row.signCount}, ${this.sql.array(row.transports)}, ${row.createdAt})
            ON CONFLICT (id) DO NOTHING
            RETURNING id`;
        return rows.length > 0;
    }

    async listPasskeys(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT * FROM passkeys WHERE user_id = ${userId} ORDER BY created_at`;
        return rows.map(passkeyOf);
    }

    async findPasskey(id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`SELECT * FROM passkeys WHERE id = ${id}`;
        return rows[0] ? passkeyOf(rows[0]) : null;
    }

    async markPasskeyUsed(id: string, signCount: number, at: string) {
        await this.sql`UPDATE passkeys SET sign_count = ${signCount}, last_used_at = ${at} WHERE id = ${id}`;
    }

    async deletePasskey(userId: string, id: string) {
        const rows = await this.sql`DELETE FROM passkeys WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
        return rows.length > 0;
    }

    async insertPasskeyChallenge(row: PasskeyChallengeRow, now: string) {
        await this.sql`DELETE FROM passkey_challenges WHERE expires_at <= ${now}`;
        await this.sql`
            INSERT INTO passkey_challenges (challenge_hash, purpose, user_id, expires_at)
            VALUES (${row.challengeHash}, ${row.purpose}, ${row.userId}, ${row.expiresAt})`;
    }

    async takePasskeyChallenge(challengeHash: string, purpose: PasskeyChallengeRow["purpose"], now: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            DELETE FROM passkey_challenges
            WHERE challenge_hash = ${challengeHash} AND purpose = ${purpose} AND expires_at > ${now}
            RETURNING user_id, expires_at`;
        const row = rows[0];
        if (!row) return null;
        return {
            challengeHash,
            purpose,
            userId: (row.user_id as string | null) ?? null,
            expiresAt: iso(row.expires_at as Date) ?? "",
        };
    }

    async insertEmailToken(input: Parameters<Store["insertEmailToken"]>[0]) {
        await this.sql`
            INSERT INTO email_tokens (id, user_id, purpose, token_hash, expires_at)
            VALUES (${input.id}, ${input.userId}, ${input.purpose}, ${input.tokenHash}, ${input.expiresAt})`;
    }

    async takeEmailToken(tokenHash: string, purpose: "verify" | "reset", now: string) {
        const rows = await this.sql<{ userId: string }[]>`
            UPDATE email_tokens SET used_at = ${now}
            WHERE token_hash = ${tokenHash} AND purpose = ${purpose} AND used_at IS NULL AND expires_at > ${now}
            RETURNING user_id AS "userId"`;
        return rows[0] ?? null;
    }

    async insertAsset(input: Parameters<Store["insertAsset"]>[0]) {
        const rows = await this.sql<Record<string, unknown>[]>`
            INSERT INTO media_assets (
                id, user_id, folder_id, trip_id, parent_asset_id, batch_id, kind, filename, content_type,
                byte_size, storage_key, status, created_at, updated_at
            ) VALUES (
                ${input.id}, ${input.userId}, ${input.folderId ?? null}, ${input.tripId ?? null},
                ${input.parentAssetId ?? null}, ${input.batchId ?? null}, ${input.kind}, ${input.filename}, ${input.contentType},
                ${input.byteSize}, ${input.storageKey}, 'uploading', ${input.createdAt}, ${input.createdAt}
            ) RETURNING ${this.sql.unsafe(ASSET)}`;
        return assetOf(rows[0]!);
    }

    async listAssets(userId: string, query: AssetListQuery) {
        const sort = query.sort ?? "created";
        const orderExpr =
            sort === "name"
                ? this.sql`a.filename`
                : sort === "size"
                  ? this.sql`a.byte_size`
                  : sort === "recorded"
                    ? this.sql`a.recorded_at`
                    : this.sql`a.created_at`;
        const direction = query.order === "asc" ? this.sql`ASC` : this.sql`DESC`;
        // Missing recording clocks belong at the end of a date sort, not first.
        const nulls = sort === "recorded" ? this.sql`NULLS LAST` : this.sql``;
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)}
            FROM media_assets a
            WHERE a.user_id = ${userId} AND a.deleted_at IS NULL
            ${query.q ? this.sql`AND a.filename ILIKE ${`%${escapeLike(query.q)}%`} ESCAPE '\\'` : this.sql``}
            ${query.status ? this.sql`AND a.status = ${query.status}` : this.sql``}
            ${query.folderId ? this.sql`AND a.folder_id = ${query.folderId}` : this.sql``}
            ${query.tripId ? this.sql`AND a.trip_id = ${query.tripId}` : this.sql``}
            ${query.channel ? this.sql`AND a.channel = ${query.channel}` : this.sql``}
            ${query.review ? this.sql`AND a.review_status = ${query.review}` : this.sql``}
            ${query.kind ? this.sql`AND a.kind = ${query.kind}` : this.sql``}
            ${query.surface === "library" ? this.sql`AND ${this.sql.unsafe(LIBRARY_ENTRY)}` : this.sql``}
            ${
                query.surface === "pending"
                    ? this
                          .sql`AND a.kind = 'original' AND a.review_status = 'pending' AND a.status IN ('ready', 'failed')`
                    : this.sql``
            }
            ${
                query.favorite
                    ? this.sql`AND EXISTS (SELECT 1 FROM favorites f WHERE f.asset_id = a.id AND f.user_id = ${userId})`
                    : this.sql``
            }
            ${
                query.collectionId
                    ? this.sql`AND EXISTS (
                        SELECT 1 FROM collection_assets ca
                        JOIN collections c ON c.id = ca.collection_id
                        WHERE ca.asset_id = a.id AND ca.collection_id = ${query.collectionId} AND c.user_id = ${userId}
                    )`
                    : this.sql``
            }
            ORDER BY ${orderExpr} ${direction} ${nulls}
            LIMIT 500`;
        return rows.map(assetOf);
    }

    async getAsset(userId: string, id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets
            WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL`;
        return rows[0] ? assetOf(rows[0]) : null;
    }

    async getAssetById(id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets WHERE id = ${id} AND deleted_at IS NULL`;
        return rows[0] ? assetOf(rows[0]) : null;
    }

    async findOriginalBySha256(userId: string, sha256: string, exceptAssetId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets
            WHERE user_id = ${userId} AND id <> ${exceptAssetId} AND deleted_at IS NULL
              AND kind = 'original' AND sha256 = ${sha256}
              AND status IN ('processing', 'ready')
            ORDER BY created_at ASC
            LIMIT 1`;
        return rows[0] ? assetOf(rows[0]) : null;
    }

    async updateAsset(id: string, patch: Partial<AssetRow>, at: string) {
        await this.sql`
            UPDATE media_assets SET
                folder_id = COALESCE(${patch.folderId === undefined ? null : patch.folderId}, folder_id),
                trip_id = CASE WHEN ${patch.tripId === undefined} THEN trip_id ELSE ${patch.tripId ?? null} END,
                batch_id = COALESCE(${patch.batchId ?? null}::uuid, batch_id),
                status = COALESCE(${patch.status ?? null}, status),
                byte_size = COALESCE(${patch.byteSize ?? null}, byte_size),
                error = CASE WHEN ${patch.error === undefined} THEN error ELSE ${patch.error ?? null} END,
                sha256 = COALESCE(${patch.sha256 ?? null}, sha256),
                poster_storage_key = COALESCE(${patch.posterStorageKey ?? null}, poster_storage_key),
                playback_storage_key = COALESCE(${patch.playbackStorageKey ?? null}, playback_storage_key),
                playback_byte_size = COALESCE(${patch.playbackByteSize ?? null}, playback_byte_size),
                duration_sec = COALESCE(${patch.durationSec ?? null}, duration_sec),
                width = COALESCE(${patch.width ?? null}, width),
                height = COALESCE(${patch.height ?? null}, height),
                recorded_at = COALESCE(${patch.recordedAt ?? null}, recorded_at),
                camera_label = COALESCE(${patch.cameraLabel ?? null}, camera_label),
                channel = COALESCE(${patch.channel ?? null}, channel),
                has_gps = CASE WHEN ${patch.hasGps === undefined} THEN has_gps ELSE ${patch.hasGps ?? false} END,
                distance_m = COALESCE(${patch.distanceM ?? null}, distance_m),
                max_speed_mps = COALESCE(${patch.maxSpeedMps ?? null}, max_speed_mps),
                review_status = CASE WHEN ${patch.reviewStatus === undefined} THEN review_status ELSE ${patch.reviewStatus ?? "pending"} END,
                description = CASE WHEN ${patch.description === undefined} THEN description ELSE ${patch.description ?? ""} END,
                overlay = CASE WHEN ${patch.overlay === undefined} THEN overlay ELSE ${this.sql.json(asJson(patch.overlay ?? {}))} END,
                visibility = CASE WHEN ${patch.visibility === undefined} THEN visibility ELSE ${patch.visibility ?? "private"} END,
                updated_at = ${at}
            WHERE id = ${id}`;
    }

    async softDeleteAsset(userId: string, id: string, at: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            UPDATE media_assets SET deleted_at = ${at}, updated_at = ${at}
            WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL
            RETURNING ${this.sql.unsafe(ASSET)}`;
        return rows[0] ? assetOf(rows[0]) : null;
    }

    async usageBytes(userId: string) {
        const rows = await this.sql<{ bytes: string | number | null }[]>`
            SELECT COALESCE(SUM(byte_size), 0) AS bytes
            FROM media_assets
            WHERE user_id = ${userId} AND deleted_at IS NULL AND status <> 'failed'`;
        return num(rows[0]?.bytes) ?? 0;
    }

    async storageKeysForUser(userId: string) {
        const rows = await this.sql<
            { storageKey: string; posterStorageKey: string | null; playbackStorageKey: string | null }[]
        >`
            SELECT storage_key AS "storageKey", poster_storage_key AS "posterStorageKey",
                playback_storage_key AS "playbackStorageKey"
            FROM media_assets WHERE user_id = ${userId}`;
        const keys: string[] = [];
        for (const row of rows) {
            keys.push(row.storageKey);
            if (row.posterStorageKey) keys.push(row.posterStorageKey);
            if (row.playbackStorageKey) keys.push(row.playbackStorageKey);
        }
        return keys;
    }

    async insertUpload(row: UploadRow) {
        await this.sql`
            INSERT INTO upload_sessions (id, user_id, asset_id, s3_upload_id, part_size, byte_size, status, created_at, expires_at)
            VALUES (${row.id}, ${row.userId}, ${row.assetId}, ${row.s3UploadId}, ${row.partSize}, ${row.byteSize}, ${row.status}, ${row.createdAt}, ${row.expiresAt})`;
    }

    async getUpload(userId: string, id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", asset_id AS "assetId", s3_upload_id AS "s3UploadId",
                part_size AS "partSize", byte_size AS "byteSize", status, created_at AS "createdAt",
                expires_at AS "expiresAt", completed_at AS "completedAt"
            FROM upload_sessions WHERE id = ${id} AND user_id = ${userId}`;
        return rows[0] ? uploadOf(rows[0]) : null;
    }

    async listOpenUploads(userId: string, now: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", asset_id AS "assetId", s3_upload_id AS "s3UploadId",
                part_size AS "partSize", byte_size AS "byteSize", status, created_at AS "createdAt",
                expires_at AS "expiresAt", completed_at AS "completedAt"
            FROM upload_sessions
            WHERE user_id = ${userId} AND status = 'open' AND expires_at > ${now}
            ORDER BY created_at DESC`;
        return rows.map(uploadOf);
    }

    async savePart(uploadId: string, part: { partNumber: number; etag: string; size: number }) {
        await this.sql`
            INSERT INTO upload_parts (upload_session_id, part_number, etag, size)
            VALUES (${uploadId}, ${part.partNumber}, ${part.etag}, ${part.size})
            ON CONFLICT (upload_session_id, part_number) DO UPDATE SET etag = EXCLUDED.etag, size = EXCLUDED.size`;
    }

    async listParts(uploadId: string) {
        const rows = await this.sql<{ partNumber: number; etag: string; size: string | number }[]>`
            SELECT part_number AS "partNumber", etag, size
            FROM upload_parts WHERE upload_session_id = ${uploadId} ORDER BY part_number`;
        return rows.map((row) => ({ partNumber: Number(row.partNumber), etag: row.etag, size: Number(row.size) }));
    }

    async markUpload(id: string, status: "completed" | "aborted", at: string) {
        await this.sql`
            UPDATE upload_sessions
            SET status = ${status}, completed_at = CASE WHEN ${status} = 'completed' THEN ${at} ELSE completed_at END
            WHERE id = ${id}`;
    }

    async commitUpload(userId: string, uploadId: string, at: string, sha256?: string) {
        return this.sql.begin(async (tx) => {
            const uploads = await tx<Record<string, unknown>[]>`
                SELECT id, user_id AS "userId", asset_id AS "assetId", s3_upload_id AS "s3UploadId",
                    part_size AS "partSize", byte_size AS "byteSize", status, created_at AS "createdAt",
                    expires_at AS "expiresAt", completed_at AS "completedAt"
                FROM upload_sessions WHERE id = ${uploadId} AND user_id = ${userId} FOR UPDATE`;
            const upload = uploads[0] ? uploadOf(uploads[0]) : null;
            if (!upload || upload.status === "aborted") return null;
            if (upload.status === "open") {
                if (sha256) {
                    // Held until commit, so the next copy sees this one in processing.
                    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${sha256}`}, 0))`;
                    const taken = await tx`
                        SELECT 1 FROM media_assets
                        WHERE user_id = ${userId} AND id <> ${upload.assetId} AND deleted_at IS NULL
                          AND kind = 'original' AND sha256 = ${sha256}
                          AND status IN ('processing', 'ready')
                        LIMIT 1`;
                    if (taken.length > 0) return "duplicate" as const;
                    await tx`UPDATE media_assets SET sha256 = ${sha256} WHERE id = ${upload.assetId}`;
                }
                await tx`UPDATE upload_sessions SET status = 'completed', completed_at = ${at} WHERE id = ${upload.id}`;
                await tx`UPDATE media_assets SET status = 'processing', updated_at = ${at} WHERE id = ${upload.assetId}`;
                const jobId = crypto.randomUUID();
                try {
                    await tx`
                        INSERT INTO processing_jobs (id, user_id, asset_id, kind, status, run_after, created_at, updated_at)
                        VALUES (${jobId}, ${userId}, ${upload.assetId}, 'ingest', 'queued', ${at}, ${at}, ${at})`;
                } catch (err) {
                    if (!isUnique(err)) throw err;
                }
            }
            const assets = await tx<Record<string, unknown>[]>`
                SELECT ${tx.unsafe(ASSET)} FROM media_assets WHERE id = ${upload.assetId} AND deleted_at IS NULL`;
            return assets[0] ? assetOf(assets[0]) : null;
        });
    }

    async abortUpload(userId: string, uploadId: string, at: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            UPDATE upload_sessions SET status = 'aborted'
            WHERE id = ${uploadId} AND user_id = ${userId} AND status = 'open'
            RETURNING id, user_id AS "userId", asset_id AS "assetId", s3_upload_id AS "s3UploadId",
                part_size AS "partSize", byte_size AS "byteSize", status, created_at AS "createdAt",
                expires_at AS "expiresAt", completed_at AS "completedAt"`;
        const existing = rows[0] ? uploadOf(rows[0]) : await this.getUpload(userId, uploadId);
        if (!existing) return null;
        await this.sql`
            UPDATE media_assets SET status = 'failed', error = 'aborted', deleted_at = ${at}, updated_at = ${at}
            WHERE id = ${existing.assetId} AND user_id = ${userId} AND status = 'uploading'`;
        return existing;
    }

    async listExpiredUploads(now: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", asset_id AS "assetId", s3_upload_id AS "s3UploadId",
                part_size AS "partSize", byte_size AS "byteSize", status, created_at AS "createdAt",
                expires_at AS "expiresAt", completed_at AS "completedAt"
            FROM upload_sessions WHERE status = 'open' AND expires_at <= ${now}`;
        return rows.map(uploadOf);
    }

    async insertTrip(row: Parameters<Store["insertTrip"]>[0]) {
        await this.sql`
            INSERT INTO trips (
                id, user_id, folder_id, title, started_at, ended_at, distance_m, avg_speed_mps, max_speed_mps,
                start_label, end_label, notes, event_count, created_at, updated_at
            ) VALUES (
                ${row.id}, ${row.userId}, ${row.folderId}, ${row.title}, ${row.startedAt}, ${row.endedAt},
                ${row.distanceM}, ${row.avgSpeedMps}, ${row.maxSpeedMps}, ${row.startLabel}, ${row.endLabel},
                ${row.notes}, ${row.eventCount}, ${row.createdAt}, ${row.updatedAt}
            )`;
    }

    async listTrips(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT * FROM trips WHERE user_id = ${userId} AND deleted_at IS NULL ORDER BY started_at DESC NULLS LAST`;
        return rows.map(tripOf);
    }

    async getTrip(userId: string, id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT * FROM trips WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL`;
        return rows[0] ? tripOf(rows[0]) : null;
    }

    async updateTrip(userId: string, id: string, patch: Partial<Parameters<Store["insertTrip"]>[0]>, at: string) {
        const current = await this.getTrip(userId, id);
        if (!current) return null;
        const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
        const next = { ...current, ...defined, id: current.id, userId: current.userId, updatedAt: at };
        await this.sql`
            UPDATE trips SET title = ${next.title}, started_at = ${next.startedAt}, ended_at = ${next.endedAt},
                distance_m = ${next.distanceM}, avg_speed_mps = ${next.avgSpeedMps}, max_speed_mps = ${next.maxSpeedMps},
                start_label = ${next.startLabel}, end_label = ${next.endLabel}, notes = ${next.notes},
                event_count = ${next.eventCount}, folder_id = ${next.folderId}, updated_at = ${at}
            WHERE id = ${id} AND user_id = ${userId}`;
        return next;
    }

    async softDeleteTrip(userId: string, id: string, at: string) {
        const rows = await this
            .sql`UPDATE trips SET deleted_at = ${at}, updated_at = ${at} WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL RETURNING id`;
        return rows.length > 0;
    }

    async insertFolder(row: Parameters<Store["insertFolder"]>[0]) {
        await this
            .sql`INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (${row.id}, ${row.userId}, ${row.parentId}, ${row.name}, ${row.createdAt}, ${row.createdAt})`;
    }

    async listFolders(userId: string) {
        const rows = await this.sql<
            Record<string, unknown>[]
        >`SELECT id, user_id AS "userId", parent_id AS "parentId", name, created_at AS "createdAt" FROM folders WHERE user_id = ${userId} ORDER BY name`;
        return rows.map((row) => ({
            id: String(row.id),
            userId: String(row.userId),
            parentId: (row.parentId as string | null) ?? null,
            name: String(row.name),
            createdAt: iso(row.createdAt as Date) ?? "",
        }));
    }

    async deleteFolder(userId: string, id: string) {
        const rows = await this.sql`DELETE FROM folders WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
        return rows.length > 0;
    }

    async insertCollection(row: Parameters<Store["insertCollection"]>[0]) {
        await this
            .sql`INSERT INTO collections (id, user_id, name, visibility, created_at) VALUES (${row.id}, ${row.userId}, ${row.name}, ${row.visibility}, ${row.createdAt})`;
    }

    async listCollections(userId: string) {
        const rows = await this.sql<
            Record<string, unknown>[]
        >`SELECT id, user_id AS "userId", name, visibility, created_at AS "createdAt" FROM collections WHERE user_id = ${userId} ORDER BY name`;
        return rows.map(collectionOf);
    }

    async getCollection(userId: string, id: string) {
        const rows = await this.sql<
            Record<string, unknown>[]
        >`SELECT id, user_id AS "userId", name, visibility, created_at AS "createdAt" FROM collections WHERE id = ${id} AND user_id = ${userId}`;
        return rows[0] ? collectionOf(rows[0]) : null;
    }

    async getCollectionById(id: string) {
        const rows = await this.sql<
            Record<string, unknown>[]
        >`SELECT id, user_id AS "userId", name, visibility, created_at AS "createdAt" FROM collections WHERE id = ${id}`;
        return rows[0] ? collectionOf(rows[0]) : null;
    }

    async updateCollection(userId: string, id: string, patch: Partial<Pick<CollectionRow, "name" | "visibility">>) {
        const rows = await this.sql<Record<string, unknown>[]>`
            UPDATE collections SET
                name = CASE WHEN ${patch.name === undefined} THEN name ELSE ${patch.name ?? ""} END,
                visibility = CASE WHEN ${patch.visibility === undefined} THEN visibility ELSE ${patch.visibility ?? "private"} END
            WHERE id = ${id} AND user_id = ${userId}
            RETURNING id, user_id AS "userId", name, visibility, created_at AS "createdAt"`;
        return rows[0] ? collectionOf(rows[0]) : null;
    }

    async deleteCollection(userId: string, id: string) {
        const rows = await this.sql`DELETE FROM collections WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
        return rows.length > 0;
    }

    async listCollectionIdsForAsset(userId: string, assetId: string) {
        const rows = await this.sql<{ collectionId: string }[]>`
            SELECT ca.collection_id AS "collectionId"
            FROM collection_assets ca
            JOIN collections c ON c.id = ca.collection_id
            WHERE c.user_id = ${userId} AND ca.asset_id = ${assetId}`;
        return rows.map((row) => row.collectionId);
    }

    async listCollectionAssetIds(collectionId: string) {
        const rows = await this.sql<{ assetId: string }[]>`
            SELECT ca.asset_id AS "assetId" FROM collection_assets ca WHERE ca.collection_id = ${collectionId}`;
        return rows.map((row) => row.assetId);
    }

    async listPublicGalleryAssets() {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)}
            FROM media_assets a
            WHERE a.deleted_at IS NULL
              AND a.visibility = 'public'
              AND a.status = 'ready'
              AND a.review_status = 'approved'
              AND a.content_type LIKE 'video/%'
            ORDER BY a.recorded_at DESC NULLS LAST, a.created_at DESC
            LIMIT 500`;
        return rows.map(assetOf);
    }

    async listPublicPlaylists() {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", name, visibility, created_at AS "createdAt"
            FROM collections
            WHERE visibility = 'public'
            ORDER BY name
            LIMIT 500`;
        return rows.map(collectionOf);
    }

    async listPublicPlaylistAssets(collectionId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)}
            FROM media_assets a
            JOIN collection_assets ca ON ca.asset_id = a.id
            WHERE ca.collection_id = ${collectionId}
              AND a.deleted_at IS NULL
              AND a.status = 'ready'
              AND a.review_status = 'approved'
              AND a.content_type LIKE 'video/%'
              AND a.visibility IN ('public', 'unlisted')
            ORDER BY a.recorded_at DESC NULLS LAST, a.created_at DESC
            LIMIT 500`;
        return rows.map(assetOf);
    }

    async addCollectionAsset(userId: string, collectionId: string, assetId: string) {
        const owned = await this.sql`SELECT id FROM collections WHERE id = ${collectionId} AND user_id = ${userId}`;
        const asset = await this.getAsset(userId, assetId);
        if (owned.length === 0 || !asset) return false;
        await this
            .sql`INSERT INTO collection_assets (collection_id, asset_id) VALUES (${collectionId}, ${assetId}) ON CONFLICT DO NOTHING`;
        return true;
    }

    async removeCollectionAsset(userId: string, collectionId: string, assetId: string) {
        const rows = await this.sql`
            DELETE FROM collection_assets ca USING collections c
            WHERE ca.collection_id = c.id AND c.user_id = ${userId} AND ca.collection_id = ${collectionId} AND ca.asset_id = ${assetId}
            RETURNING ca.asset_id`;
        return rows.length > 0;
    }

    async setFavorite(userId: string, assetId: string, on: boolean, at: string) {
        const asset = await this.getAsset(userId, assetId);
        if (!asset) return false;
        if (on) {
            await this
                .sql`INSERT INTO favorites (user_id, asset_id, created_at) VALUES (${userId}, ${assetId}, ${at}) ON CONFLICT DO NOTHING`;
        } else {
            await this.sql`DELETE FROM favorites WHERE user_id = ${userId} AND asset_id = ${assetId}`;
        }
        return true;
    }

    async replaceTags(userId: string, assetId: string, names: string[]) {
        const asset = await this.getAsset(userId, assetId);
        if (!asset) return [];
        const clean = [...new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
        await this.sql.begin(async (tx) => {
            await tx`DELETE FROM asset_tags WHERE asset_id = ${assetId}`;
            for (const name of clean) {
                const id = crypto.randomUUID();
                const tags = await tx<{ id: string }[]>`
                    INSERT INTO tags (id, user_id, name) VALUES (${id}, ${userId}, ${name})
                    ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
                    RETURNING id`;
                await tx`INSERT INTO asset_tags (asset_id, tag_id) VALUES (${assetId}, ${tags[0]!.id}) ON CONFLICT DO NOTHING`;
            }
        });
        return clean;
    }

    async tagsForAsset(userId: string, assetId: string) {
        const rows = await this.sql<{ name: string }[]>`
            SELECT t.name FROM tags t
            JOIN asset_tags at ON at.tag_id = t.id
            WHERE at.asset_id = ${assetId} AND t.user_id = ${userId}
            ORDER BY t.name`;
        return rows.map((row) => row.name);
    }

    async insertNote(row: Parameters<Store["insertNote"]>[0]) {
        await this.sql`
            INSERT INTO notes (id, user_id, asset_id, trip_id, body, created_at, updated_at)
            VALUES (${row.id}, ${row.userId}, ${row.assetId}, ${row.tripId}, ${row.body}, ${row.createdAt}, ${row.updatedAt})`;
    }

    async listNotes(userId: string, filter: { assetId?: string; tripId?: string }) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", asset_id AS "assetId", trip_id AS "tripId", body,
                created_at AS "createdAt", updated_at AS "updatedAt"
            FROM notes WHERE user_id = ${userId}
            ${filter.assetId ? this.sql`AND asset_id = ${filter.assetId}` : this.sql``}
            ${filter.tripId ? this.sql`AND trip_id = ${filter.tripId}` : this.sql``}
            ORDER BY created_at DESC`;
        return rows.map(noteOf);
    }

    async updateNote(userId: string, id: string, body: string, at: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            UPDATE notes SET body = ${body}, updated_at = ${at}
            WHERE id = ${id} AND user_id = ${userId}
            RETURNING id, user_id AS "userId", asset_id AS "assetId", trip_id AS "tripId", body,
                created_at AS "createdAt", updated_at AS "updatedAt"`;
        return rows[0] ? noteOf(rows[0]) : null;
    }

    async deleteNote(userId: string, id: string) {
        const rows = await this.sql`DELETE FROM notes WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
        return rows.length > 0;
    }

    async insertProject(row: Parameters<Store["insertProject"]>[0]) {
        await this.sql.begin(async (tx) => {
            await tx`
                INSERT INTO editor_projects (id, user_id, trip_id, title, state, created_at, updated_at)
                VALUES (${row.id}, ${row.userId}, ${row.tripId}, ${row.title}, ${tx.json(asJson(row.state))}, ${row.createdAt}, ${row.updatedAt})`;
            for (const assetId of row.assetIds) {
                await tx`INSERT INTO editor_project_assets (project_id, asset_id) VALUES (${row.id}, ${assetId})`;
            }
        });
    }

    async listProjects(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", trip_id AS "tripId", title, state, created_at AS "createdAt",
                updated_at AS "updatedAt", deleted_at AS "deletedAt"
            FROM editor_projects WHERE user_id = ${userId} AND deleted_at IS NULL ORDER BY updated_at DESC`;
        const result = [];
        for (const row of rows) result.push(await this.projectOf(row));
        return result;
    }

    async getProject(userId: string, id: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", trip_id AS "tripId", title, state, created_at AS "createdAt",
                updated_at AS "updatedAt", deleted_at AS "deletedAt"
            FROM editor_projects WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL`;
        return rows[0] ? this.projectOf(rows[0]) : null;
    }

    async updateProject(userId: string, id: string, patch: Parameters<Store["updateProject"]>[2], at: string) {
        const current = await this.getProject(userId, id);
        if (!current) return null;
        const next = {
            ...current,
            title: patch.title ?? current.title,
            state: patch.state === undefined ? current.state : patch.state,
            tripId: patch.tripId === undefined ? current.tripId : patch.tripId,
            assetIds: patch.assetIds ?? current.assetIds,
            updatedAt: at,
        };
        await this.sql.begin(async (tx) => {
            await tx`
                UPDATE editor_projects SET title = ${next.title}, state = ${tx.json(asJson(next.state))},
                    trip_id = ${next.tripId}, updated_at = ${at}
                WHERE id = ${id} AND user_id = ${userId}`;
            if (patch.assetIds) {
                await tx`DELETE FROM editor_project_assets WHERE project_id = ${id}`;
                for (const assetId of patch.assetIds) {
                    await tx`INSERT INTO editor_project_assets (project_id, asset_id) VALUES (${id}, ${assetId}) ON CONFLICT DO NOTHING`;
                }
            }
        });
        return next;
    }

    async softDeleteProject(userId: string, id: string, at: string) {
        const rows = await this
            .sql`UPDATE editor_projects SET deleted_at = ${at}, updated_at = ${at} WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL RETURNING id`;
        return rows.length > 0;
    }

    async insertShare(row: Parameters<Store["insertShare"]>[0]) {
        await this.sql`
            INSERT INTO share_links (id, user_id, asset_id, trip_id, token_hash, password_hash, expires_at, allow_download, created_at)
            VALUES (${row.id}, ${row.userId}, ${row.assetId}, ${row.tripId}, ${row.tokenHash}, ${row.passwordHash}, ${row.expiresAt}, ${row.allowDownload}, ${row.createdAt})`;
    }

    async listShares(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", asset_id AS "assetId", trip_id AS "tripId", token_hash AS "tokenHash",
                password_hash AS "passwordHash", expires_at AS "expiresAt", revoked_at AS "revokedAt",
                allow_download AS "allowDownload", created_at AS "createdAt"
            FROM share_links WHERE user_id = ${userId} ORDER BY created_at DESC`;
        return rows.map(shareOf);
    }

    async findShareByHash(tokenHash: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", asset_id AS "assetId", trip_id AS "tripId", token_hash AS "tokenHash",
                password_hash AS "passwordHash", expires_at AS "expiresAt", revoked_at AS "revokedAt",
                allow_download AS "allowDownload", created_at AS "createdAt"
            FROM share_links WHERE token_hash = ${tokenHash}`;
        return rows[0] ? shareOf(rows[0]) : null;
    }

    async revokeShare(userId: string, id: string, at: string) {
        const rows = await this
            .sql`UPDATE share_links SET revoked_at = ${at} WHERE id = ${id} AND user_id = ${userId} AND revoked_at IS NULL RETURNING id`;
        return rows.length > 0;
    }

    async upsertGpsSummary(input: Parameters<Store["upsertGpsSummary"]>[0]) {
        await this.sql`
            INSERT INTO gps_tracks (
                id, user_id, asset_id, point_count, started_at, ended_at, distance_m, max_speed_mps, points, created_at,
                telemetry_version
            ) VALUES (
                ${input.id}, ${input.userId}, ${input.assetId}, ${input.pointCount}, ${input.startedAt}, ${input.endedAt},
                ${input.distanceM}, ${input.maxSpeedMps}, ${this.sql.json(asJson(input.points ?? []))}, ${input.createdAt},
                ${input.telemetryVersion ?? 0}
            )
            ON CONFLICT (asset_id) DO UPDATE SET
                telemetry_version = EXCLUDED.telemetry_version,
                point_count = EXCLUDED.point_count,
                started_at = EXCLUDED.started_at,
                ended_at = EXCLUDED.ended_at,
                distance_m = EXCLUDED.distance_m,
                max_speed_mps = EXCLUDED.max_speed_mps,
                points = CASE WHEN ${input.points === undefined} THEN gps_tracks.points ELSE EXCLUDED.points END`;
        await this.sql`
            UPDATE media_assets SET has_gps = ${input.pointCount > 0}, distance_m = ${input.distanceM},
                max_speed_mps = ${input.maxSpeedMps}, updated_at = ${input.createdAt}
            WHERE id = ${input.assetId} AND user_id = ${input.userId}`;
    }

    async enqueueJob(row: JobRow) {
        try {
            await this.sql`
                INSERT INTO processing_jobs (id, user_id, asset_id, kind, status, attempts, max_attempts, run_after, payload, created_at, updated_at)
                VALUES (${row.id}, ${row.userId}, ${row.assetId}, ${row.kind}, ${row.status}, ${row.attempts}, ${row.maxAttempts}, ${row.runAfter}, ${this.sql.json(asJson(row.payload ?? {}))}, ${row.runAfter}, ${row.runAfter})`;
            return true;
        } catch (err) {
            if (isUnique(err)) return false;
            throw err;
        }
    }

    async claimJob(workerId: string, now: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            UPDATE processing_jobs SET status = 'running', attempts = attempts + 1, locked_at = ${now},
                locked_by = ${workerId}, updated_at = ${now}
            WHERE id = (
                SELECT j.id FROM processing_jobs j
                LEFT JOIN media_assets a ON a.id = j.asset_id AND a.status = 'processing'
                WHERE j.status = 'queued' AND j.run_after <= ${now}
                ORDER BY
                    CASE WHEN j.kind NOT IN ('plates', 'playback', 'distance', 'analysis', 'overlay-gps') THEN 0 WHEN a.id IS NOT NULL THEN 1 ELSE 2 END,
                    CASE WHEN j.kind IN ('plates', 'playback', 'distance', 'analysis', 'overlay-gps') THEN a.created_at END,
                    CASE j.kind WHEN 'analysis' THEN 3 WHEN 'distance' THEN 2 WHEN 'plates' THEN 1 ELSE 0 END,
                    j.run_after
                FOR UPDATE OF j SKIP LOCKED
                LIMIT 1
            )
            RETURNING ${this.sql.unsafe(JOB)}`;
        return rows[0] ? jobOf(rows[0]) : null;
    }

    async finishJob(id: string, at: string, workerId?: string) {
        if (workerId == null) {
            await this.sql`UPDATE processing_jobs SET status = 'succeeded', updated_at = ${at} WHERE id = ${id}`;
            return;
        }
        await this.sql`
            UPDATE processing_jobs SET status = 'succeeded', locked_at = NULL, locked_by = NULL, updated_at = ${at}
            WHERE id = ${id} AND status = 'running' AND locked_by = ${workerId}`;
    }

    async touchJob(id: string, workerId: string, at: string) {
        await this.sql`
            UPDATE processing_jobs SET locked_at = ${at}, updated_at = ${at}
            WHERE id = ${id} AND status = 'running' AND locked_by = ${workerId}`;
    }

    async failJob(id: string, error: string, at: string, retryAt: string | null, workerId?: string) {
        const held = workerId == null ? this.sql`` : this.sql`AND status = 'running' AND locked_by = ${workerId}`;
        if (retryAt) {
            await this.sql`
                UPDATE processing_jobs SET status = 'queued', last_error = ${error}, run_after = ${retryAt},
                    locked_at = NULL, locked_by = NULL, updated_at = ${at}
                WHERE id = ${id} AND attempts < max_attempts ${held}`;
            await this.sql`
                UPDATE processing_jobs SET status = 'failed', last_error = ${error}, locked_at = NULL, locked_by = NULL,
                    updated_at = ${at}
                WHERE id = ${id} AND attempts >= max_attempts AND status <> 'succeeded' ${held}`;
            return;
        }
        await this.sql`
            UPDATE processing_jobs SET status = 'failed', last_error = ${error}, locked_at = NULL, locked_by = NULL,
                updated_at = ${at}
            WHERE id = ${id} ${held}`;
    }

    async requeueStaleJobs(now: string, staleBefore: string) {
        const rows = await this.sql`
            UPDATE processing_jobs SET status = 'queued', run_after = ${now}, locked_at = NULL, locked_by = NULL, updated_at = ${now}
            WHERE status = 'running' AND locked_at IS NOT NULL AND locked_at <= ${staleBefore}
            RETURNING id`;
        return rows.length;
    }

    async requeueWorkerJobs(workerId: string, now: string) {
        const rows = await this.sql`
            UPDATE processing_jobs SET status = 'queued', run_after = ${now}, locked_at = NULL, locked_by = NULL, updated_at = ${now}
            WHERE status = 'running' AND locked_by = ${workerId}
            RETURNING id`;
        return rows.length;
    }

    async listJobsForAssets(assetIds: string[]) {
        if (assetIds.length === 0) return [];
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(JOB)} FROM processing_jobs
            WHERE asset_id IN ${this.sql(assetIds)}
            ORDER BY created_at, updated_at`;
        return rows.map(jobOf);
    }

    async listProcessingAssets(userId?: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets
            WHERE deleted_at IS NULL AND status = 'processing'
            ${userId === undefined ? this.sql`` : this.sql`AND user_id = ${userId}`}
            ORDER BY created_at`;
        return rows.map(assetOf);
    }

    async setProcessingSteps(
        id: string,
        steps: ProcessingSteps | null,
        mode: "replace" | "merge",
        durations: ProcessingDurations = {},
    ) {
        const next = () => this.sql`${this.sql.json(asJson(steps ?? {}))}::jsonb`;
        const measured = () => this.sql`${this.sql.json(asJson(durations))}::jsonb`;
        if (mode === "merge") {
            await this.sql`
                UPDATE media_assets SET
                    processing_steps = processing_steps || ${next()},
                    processing_durations =
                        (COALESCE(processing_durations, '{}'::jsonb) - ARRAY(SELECT jsonb_object_keys(${next()}))) || ${measured()}
                WHERE id = ${id} AND processing_steps IS NOT NULL`;
            return;
        }
        if (!steps) {
            await this.sql`
                UPDATE media_assets SET processing_steps = NULL, processing_durations = NULL WHERE id = ${id}`;
            return;
        }
        await this.sql`
            UPDATE media_assets SET
                processing_steps = ${next()},
                processing_durations = COALESCE((
                    SELECT jsonb_object_agg(kept.key, kept.value)
                    FROM jsonb_each(COALESCE(processing_durations, '{}'::jsonb)) kept
                    WHERE processing_steps -> kept.key = ${next()} -> kept.key
                ), '{}'::jsonb) || ${measured()}
            WHERE id = ${id}`;
    }

    async releaseProcessingAssets(ids: string[], at: string) {
        if (ids.length === 0) return [];
        const rows = await this.sql<Record<string, unknown>[]>`
            UPDATE media_assets
            SET status = CASE WHEN error IS NOT NULL THEN 'failed' ELSE 'ready' END, updated_at = ${at}
            WHERE id IN ${this.sql(ids)} AND status = 'processing' AND deleted_at IS NULL
            RETURNING ${this.sql.unsafe(ASSET)}`;
        return rows.map(assetOf);
    }

    async putUploadBatch(row: UploadBatchRow) {
        if (row.expected.length === 0) {
            await this.sql`DELETE FROM upload_batches WHERE user_id = ${row.userId} AND batch_id = ${row.batchId}`;
            return;
        }
        await this.sql`
            INSERT INTO upload_batches (user_id, batch_id, expected, expires_at)
            VALUES (${row.userId}, ${row.batchId}, ${this.sql.json(asJson(row.expected))}, ${row.expiresAt})
            ON CONFLICT (user_id, batch_id) DO UPDATE SET expected = EXCLUDED.expected, expires_at = EXCLUDED.expires_at`;
    }

    async getUploadBatch(userId: string, batchId: string, now: string) {
        const rows = await this.sql<{ expected: unknown; expiresAt: Date }[]>`
            SELECT expected, expires_at AS "expiresAt" FROM upload_batches
            WHERE user_id = ${userId} AND batch_id = ${batchId} AND expires_at > ${now}`;
        const row = rows[0];
        if (!row) return null;
        const expected = Array.isArray(row.expected)
            ? row.expected.filter((name): name is string => typeof name === "string")
            : [];
        return { userId, batchId, expected, expiresAt: iso(row.expiresAt) ?? "" };
    }

    async insertNotification(row: Parameters<Store["insertNotification"]>[0]) {
        await this.sql`
            INSERT INTO notifications (id, user_id, kind, payload, created_at)
            VALUES (${row.id}, ${row.userId}, ${row.kind}, ${this.sql.json(asJson(row.payload))}, ${row.createdAt})`;
    }

    async listNotifications(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT id, user_id AS "userId", kind, payload, read_at AS "readAt", created_at AS "createdAt"
            FROM notifications WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 50`;
        return rows.map((row) => ({
            id: String(row.id),
            userId: String(row.userId),
            kind: String(row.kind),
            payload: row.payload,
            readAt: iso(row.readAt as Date | null),
            createdAt: iso(row.createdAt as Date) ?? "",
        }));
    }

    async markNotificationRead(userId: string, id: string, at: string) {
        const rows = await this
            .sql`UPDATE notifications SET read_at = ${at} WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
        return rows.length > 0;
    }

    async summary(userId: string) {
        const assetRows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.user_id = ${userId} AND a.deleted_at IS NULL`;
        const trackRows = await this.sql<{ assetId: string; points: unknown }[]>`
            SELECT asset_id AS "assetId", points FROM gps_tracks WHERE user_id = ${userId}`;
        const counts = await this.sql<{ trips: number; favorites: number; playlists: number }[]>`
            SELECT
                (SELECT COUNT(*) FROM trips WHERE user_id = ${userId} AND deleted_at IS NULL)::int AS trips,
                (SELECT COUNT(*) FROM favorites WHERE user_id = ${userId})::int AS favorites,
                (SELECT COUNT(*) FROM collections WHERE user_id = ${userId})::int AS playlists`;
        const tracks = new Map(trackRows.map((row) => [row.assetId, asPoints(row.points)]));
        const row = counts[0];
        return buildSummary({
            assets: assetRows.map(assetOf),
            tracks,
            plateReadings: await this.listOwnerPlateReadings(userId),
            trips: row?.trips ?? 0,
            favorites: row?.favorites ?? 0,
            playlists: row?.playlists ?? 0,
        });
    }

    async gpsPoints(assetId: string) {
        const rows = await this.sql<{ points: unknown }[]>`SELECT points FROM gps_tracks WHERE asset_id = ${assetId}`;
        return asPoints(rows[0]?.points);
    }

    async listPlateReadings(userId: string, assetId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(PLATE)} FROM plate_readings r
            JOIN media_assets a ON a.id = r.asset_id
            WHERE r.user_id = ${userId} AND r.asset_id = ${assetId} AND a.deleted_at IS NULL
            ORDER BY r.start_sec, r.number`;
        return rows.map(plateOf);
    }

    async listOwnerPlateReadings(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(PLATE)} FROM plate_readings r
            JOIN media_assets a ON a.id = r.asset_id
            WHERE r.user_id = ${userId} AND a.deleted_at IS NULL AND a.status <> 'processing'
            ORDER BY r.number, r.start_sec`;
        return rows.map(plateOf);
    }

    async replaceAutomaticPlateReadings(
        userId: string,
        assetId: string,
        readings: AutomaticPlateReading[],
        version: number,
        at: string,
    ) {
        await this.sql.begin(async (tx) => {
            await lockPlates(tx, assetId);
            const kept = await tx<Record<string, unknown>[]>`
                SELECT ${tx.unsafe(PLATE)} FROM plate_readings r
                WHERE r.user_id = ${userId} AND r.asset_id = ${assetId} AND r.corrected = true`;
            const suppressed = await tx<Record<string, unknown>[]>`
                SELECT id, user_id AS "userId", asset_id AS "assetId", texts,
                    start_sec AS "startSec", end_sec AS "endSec",
                    box_x AS "boxX", box_y AS "boxY", box_w AS "boxW", box_h AS "boxH",
                    box_history AS "boxHistory", has_location AS "hasLocation", created_at AS "createdAt"
                FROM plate_suppressions WHERE user_id = ${userId} AND asset_id = ${assetId}`;
            await tx`
                DELETE FROM plate_readings
                WHERE user_id = ${userId} AND asset_id = ${assetId} AND corrected = false`;
            const plan = planReread(userId, assetId, kept.map(plateOf), readings, at, suppressed.map(suppressionRow));
            for (const row of plan.updated) await this.updatePlateRow(row, tx);
            for (const row of plan.inserted) await this.insertPlateRow(row, tx);
            await tx`
                UPDATE media_assets SET plates_version = ${version}, updated_at = ${at}
                WHERE id = ${assetId} AND user_id = ${userId}`;
        });
    }

    async deletePlateReading(userId: string, assetId: string, readingId: string, at: string) {
        return this.sql.begin(async (tx) => {
            await lockPlates(tx, assetId);
            const rows = await tx<Record<string, unknown>[]>`
                SELECT ${tx.unsafe(PLATE)} FROM plate_readings r
                JOIN media_assets a ON a.id = r.asset_id
                WHERE r.user_id = ${userId} AND r.asset_id = ${assetId} AND a.deleted_at IS NULL
                ORDER BY r.start_sec, r.number`;
            const siblings = rows.map(plateOf);
            const row = siblings.find((item) => item.id === readingId);
            if (!row) return [];
            const doomed = vehicleSightings(row, siblings);
            for (const item of doomed) {
                const gone = suppressionOf(item, at);
                await tx`
                    INSERT INTO plate_suppressions (
                        id, user_id, asset_id, texts, start_sec, end_sec,
                        box_x, box_y, box_w, box_h, box_history, has_location, created_at
                    ) VALUES (
                        ${gone.id}, ${gone.userId}, ${gone.assetId}, ${tx.json(asJson(gone.texts))},
                        ${gone.startSec}, ${gone.endSec}, ${gone.boxX}, ${gone.boxY}, ${gone.boxW}, ${gone.boxH},
                        ${tx.json(asJson(gone.boxHistory))}, ${gone.hasLocation}, ${gone.createdAt}
                    )`;
                await tx`DELETE FROM plate_readings WHERE id = ${item.id} AND user_id = ${userId}`;
            }
            return doomed.map((item) => item.id);
        });
    }

    async insertManualPlateReading(userId: string, assetId: string, reading: ManualPlateReading, at: string) {
        const asset = await this.sql<{ id: string }[]>`
            SELECT id FROM media_assets
            WHERE id = ${assetId} AND user_id = ${userId} AND deleted_at IS NULL`;
        if (!asset[0]) return null;
        const row = manualRow(userId, assetId, reading, at);
        await this.insertPlateRow(row);
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(PLATE)} FROM plate_readings r
            WHERE r.id = ${row.id} AND r.user_id = ${userId}`;
        return rows[0] ? plateOf(rows[0]) : null;
    }

    async correctPlateReading(userId: string, readingId: string, patch: PlateCorrection, at: string) {
        const current = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(PLATE)} FROM plate_readings r
            JOIN media_assets a ON a.id = r.asset_id
            WHERE r.id = ${readingId} AND r.user_id = ${userId} AND a.deleted_at IS NULL`;
        const row = current[0] ? plateOf(current[0]) : null;
        if (!row) return null;
        const siblings = await this.listPlateReadings(userId, row.assetId);
        for (const next of correctVehicle(row, siblings, patch, at)) await this.updatePlateRow(next);
        const updated = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(PLATE)} FROM plate_readings r WHERE r.id = ${readingId} AND r.user_id = ${userId}`;
        return updated[0] ? plateOf(updated[0]) : null;
    }

    private async insertPlateRow(row: PlateReadingRow, sql: PlateSql = this.sql) {
        const details = storedDetails(row);
        await sql`
            INSERT INTO plate_readings (
                id, user_id, asset_id, number, country, city, confidence,
                start_sec, end_sec, box_x, box_y, box_w, box_h,
                auto_number, auto_country, auto_city, auto_confidence, corrected, created_at, updated_at,
                country_code, region_code, region_name, parent_region, is_active_code,
                raw_plate, track_id, box_history, auto_region
            ) VALUES (
                ${row.id}, ${row.userId}, ${row.assetId}, ${row.number}, ${row.country}, ${row.city},
                ${row.confidence}, ${row.startSec}, ${row.endSec}, ${row.boxX}, ${row.boxY},
                ${row.boxW}, ${row.boxH}, ${row.autoNumber}, ${row.autoCountry}, ${row.autoCity},
                ${row.autoConfidence}, ${row.corrected}, ${row.createdAt}, ${row.updatedAt},
                ${details.countryCode}, ${details.regionCode}, ${details.regionName}, ${details.parentRegion},
                ${details.isActiveCode}, ${details.rawPlate}, ${details.trackId},
                ${sql.json(asJson(details.boxHistory))}, ${sql.json(asJson(pickRegion(row.autoRegion ?? {})))}
            )`;
    }

    private async updatePlateRow(row: PlateReadingRow, sql: PlateSql = this.sql) {
        const details = storedDetails(row);
        await sql`
            UPDATE plate_readings SET
                number = ${row.number},
                country = ${row.country},
                city = ${row.city},
                confidence = ${row.confidence},
                start_sec = ${row.startSec},
                end_sec = ${row.endSec},
                box_x = ${row.boxX},
                box_y = ${row.boxY},
                box_w = ${row.boxW},
                box_h = ${row.boxH},
                auto_number = ${row.autoNumber},
                auto_country = ${row.autoCountry},
                auto_city = ${row.autoCity},
                auto_confidence = ${row.autoConfidence},
                corrected = ${row.corrected},
                updated_at = ${row.updatedAt},
                country_code = ${details.countryCode},
                region_code = ${details.regionCode},
                region_name = ${details.regionName},
                parent_region = ${details.parentRegion},
                is_active_code = ${details.isActiveCode},
                raw_plate = ${details.rawPlate},
                track_id = ${details.trackId},
                box_history = ${sql.json(asJson(details.boxHistory))},
                auto_region = ${sql.json(asJson(pickRegion(row.autoRegion ?? {})))}
            WHERE id = ${row.id} AND user_id = ${row.userId}`;
    }

    async listVideosNeedingPlates(platesVersion: number) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
              AND a.kind IN ('original', 'export') AND a.plates_version < ${platesVersion}
            ORDER BY a.created_at`;
        return rows.map(assetOf);
    }

    async putFollowingDistance(
        userId: string,
        assetId: string,
        { segments, vehicles, facing }: VehicleAnalysis,
        version: number,
        at: string,
    ) {
        const camera = facing === "rear" ? "rear" : "front";
        await this.sql`
            INSERT INTO following_distances (asset_id, user_id, version, facing, segments, vehicles, updated_at)
            SELECT a.id, a.user_id, ${version}::smallint, ${camera}::text, ${this.sql.json(asJson(segments))}::jsonb,
                ${this.sql.json(asJson(vehicles))}::jsonb, ${at}::timestamptz
            FROM media_assets a WHERE a.id = ${assetId} AND a.user_id = ${userId} AND a.deleted_at IS NULL
            ON CONFLICT (asset_id) DO UPDATE SET version = EXCLUDED.version, facing = EXCLUDED.facing,
                segments = EXCLUDED.segments, vehicles = EXCLUDED.vehicles, updated_at = EXCLUDED.updated_at`;
    }

    async followingDistance(userId: string, assetId: string) {
        const rows = await this.sql<{ segments: unknown; vehicles: unknown; facing: string }[]>`
            SELECT d.segments, d.vehicles, d.facing FROM following_distances d
            JOIN media_assets a ON a.id = d.asset_id
            WHERE d.user_id = ${userId} AND d.asset_id = ${assetId} AND a.deleted_at IS NULL`;
        const facing = rows[0]?.facing === "rear" ? ("rear" as const) : ("front" as const);
        return { segments: readSegments(rows[0]?.segments), vehicles: readVehicles(rows[0]?.vehicles), facing };
    }

    async listVideosNeedingDistance(frontVersion: number, rearVersion = frontVersion) {
        // The versions need casts: untyped parameters inside CASE resolve to text.
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
              AND a.kind = 'original'
              AND NOT EXISTS (
                SELECT 1 FROM following_distances d
                WHERE d.asset_id = a.id
                  AND d.version >= CASE WHEN d.facing = 'rear'
                    THEN ${rearVersion}::smallint ELSE ${frontVersion}::smallint END)
            ORDER BY a.created_at`;
        return rows.map(assetOf);
    }

    async putVideoAnalysis(userId: string, assetId: string, stored: StoredAnalysis, at: string) {
        const { analysis, origin, version } = stored;
        const rows = await this.sql`
            INSERT INTO video_analyses (asset_id, user_id, origin, version, fps, width, height, frames, updated_at)
            SELECT a.id, a.user_id, ${origin}::text, ${version}::smallint, ${analysis.fps}::double precision,
                ${analysis.width}::integer, ${analysis.height}::integer,
                ${this.sql.json(asJson(compactFrames(analysis.frames)))}::jsonb, ${at}::timestamptz
            FROM media_assets a WHERE a.id = ${assetId} AND a.user_id = ${userId} AND a.deleted_at IS NULL
            ON CONFLICT (asset_id) DO UPDATE SET origin = EXCLUDED.origin, version = EXCLUDED.version,
                fps = EXCLUDED.fps, width = EXCLUDED.width, height = EXCLUDED.height,
                frames = EXCLUDED.frames, updated_at = EXCLUDED.updated_at
            WHERE EXCLUDED.origin = 'import' OR video_analyses.origin = 'auto'
            RETURNING asset_id`;
        return rows.length > 0;
    }

    async videoAnalysis(userId: string, assetId: string): Promise<StoredAnalysis | null> {
        const rows = await this.sql<
            { origin: AnalysisOrigin; version: number; fps: number; width: number; height: number; frames: unknown }[]
        >`
            SELECT v.origin, v.version, v.fps, v.width, v.height, v.frames FROM video_analyses v
            JOIN media_assets a ON a.id = v.asset_id
            WHERE v.user_id = ${userId} AND v.asset_id = ${assetId} AND a.deleted_at IS NULL`;
        const row = rows[0];
        if (!row) return null;
        const checked = checkAnalysis(row, assetId);
        if (!checked.isValid) throw new Error("stored video analysis is invalid");
        return { analysis: checked.analysis, origin: row.origin, version: row.version };
    }

    async deleteVideoAnalysis(userId: string, assetId: string) {
        const rows = await this.sql`
            DELETE FROM video_analyses WHERE user_id = ${userId} AND asset_id = ${assetId} RETURNING asset_id`;
        return rows.length > 0;
    }

    async listVideosNeedingAnalysis(version: number) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
              AND a.kind = 'original'
              AND NOT EXISTS (
                SELECT 1 FROM video_analyses v
                WHERE v.asset_id = a.id AND (v.origin = 'import' OR v.version >= ${version}))
            ORDER BY a.created_at`;
        return rows.map(assetOf);
    }

    async listApprovedTracks(userId: string) {
        const rows = await this.sql<{ assetId: string; filename: string; points: unknown }[]>`
            SELECT a.id AS "assetId", a.filename, g.points
            FROM gps_tracks g
            JOIN media_assets a ON a.id = g.asset_id
            WHERE g.user_id = ${userId} AND a.deleted_at IS NULL AND ${this.sql.unsafe(LIBRARY_ENTRY)}`;
        return rows
            .map((row) => ({ assetId: row.assetId, filename: row.filename, points: asPoints(row.points) }))
            .filter((row) => row.points.length > 0);
    }

    async listVideosNeedingGps(telemetryVersion: number) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
            AND (
                NOT EXISTS (SELECT 1 FROM gps_tracks g WHERE g.asset_id = a.id)
                OR (a.kind IN ('original', 'export') AND EXISTS (
                    SELECT 1 FROM gps_tracks g WHERE g.asset_id = a.id AND g.telemetry_version < ${telemetryVersion}
                ))
            )
            ORDER BY (a.kind = 'original') DESC, a.created_at`;
        return rows.map(assetOf);
    }

    async listVideosNeedingOverlayGps(jobKind: string, version: number) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
            AND a.kind IN ('original', 'export') AND NOT a.has_gps AND a.duration_sec > 0
            AND EXISTS (SELECT 1 FROM gps_tracks g WHERE g.asset_id = a.id AND g.point_count = 0)
            AND NOT EXISTS (
                SELECT 1 FROM processing_jobs j
                WHERE j.asset_id = a.id AND j.kind = ${jobKind}
                AND COALESCE((j.payload->>'version')::int, 0) >= ${version}
            )
            ORDER BY (a.kind = 'original') DESC, a.created_at`;
        return rows.map(assetOf);
    }

    async listVideosWithoutPlayback(jobKind: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
            AND a.playback_storage_key IS NULL
            AND NOT EXISTS (
                SELECT 1 FROM processing_jobs j
                WHERE j.asset_id = a.id AND j.kind = ${jobKind} AND j.status IN ('queued', 'running')
            )
            ORDER BY a.created_at DESC`;
        return rows.map(assetOf);
    }

    async listVideosMissingRecordedAt() {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.content_type LIKE 'video/%' AND a.recorded_at IS NULL`;
        return rows.map(assetOf);
    }

    async listVideosMissingChannel() {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.content_type LIKE 'video/%' AND a.channel IS NULL`;
        return rows.map(assetOf);
    }

    async listVideosMissingPoster() {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.deleted_at IS NULL AND a.status = 'ready' AND a.content_type LIKE 'video/%'
            AND a.poster_storage_key IS NULL`;
        return rows.map(assetOf);
    }

    async listOriginalVideos(userId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets a
            WHERE a.user_id = ${userId} AND a.deleted_at IS NULL AND a.kind = 'original'
            AND a.status <> 'uploading' AND a.content_type LIKE 'video/%'`;
        return rows.map(assetOf);
    }

    async assetsInBatch(userId: string, batchId: string) {
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets
            WHERE user_id = ${userId} AND batch_id = ${batchId} AND deleted_at IS NULL`;
        return rows.map(assetOf);
    }

    async takeAssetTree(userId: string, id: string) {
        const asset = await this.getAsset(userId, id);
        if (!asset) return [];
        const parent = asset.parentAssetId ? await this.getAsset(userId, asset.parentAssetId) : null;
        const root = parent ?? asset;
        const rows = await this.sql<Record<string, unknown>[]>`
            SELECT ${this.sql.unsafe(ASSET)} FROM media_assets
            WHERE user_id = ${userId} AND deleted_at IS NULL AND (
                id = ${root.id}
                OR parent_asset_id = ${root.id}
                OR (${root.batchId}::uuid IS NOT NULL AND batch_id = ${root.batchId}::uuid AND kind = 'sidecar')
            )`;
        const doomed = rows.map(assetOf);
        const childIds = doomed.filter((row) => row.id !== root.id).map((row) => row.id);
        if (childIds.length > 0) {
            await this.sql`DELETE FROM media_assets WHERE user_id = ${userId} AND id IN ${this.sql(childIds)}`;
        }
        await this.sql`DELETE FROM media_assets WHERE user_id = ${userId} AND id = ${root.id}`;
        return doomed;
    }

    async getSettings(userId: string) {
        const rows = await this.sql<{ document: unknown }[]>`
            SELECT document FROM user_settings WHERE user_id = ${userId}`;
        return asDocument(rows[0]?.document);
    }

    async putSettings(userId: string, document: Record<string, string>, at: string) {
        await this.sql`
            INSERT INTO user_settings (user_id, document, updated_at)
            VALUES (${userId}, ${this.sql.json(asJson(document))}, ${at})
            ON CONFLICT (user_id) DO UPDATE SET document = EXCLUDED.document, updated_at = EXCLUDED.updated_at`;
    }

    async getInstanceSetting(key: string) {
        const rows = await this.sql<{ value: string }[]>`
            SELECT value FROM instance_settings WHERE key = ${key}`;
        return rows[0]?.value ?? null;
    }

    async putInstanceSetting(key: string, value: string, at: string) {
        await this.sql`
            INSERT INTO instance_settings (key, value, updated_at)
            VALUES (${key}, ${value}, ${at})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`;
    }

    private async projectOf(row: Record<string, unknown>) {
        const links = await this.sql<{ assetId: string }[]>`
            SELECT asset_id AS "assetId" FROM editor_project_assets WHERE project_id = ${String(row.id)}`;
        return {
            id: String(row.id),
            userId: String(row.userId),
            tripId: (row.tripId as string | null) ?? null,
            title: String(row.title),
            state: row.state,
            assetIds: links.map((link) => link.assetId),
            createdAt: iso(row.createdAt as Date) ?? "",
            updatedAt: iso(row.updatedAt as Date) ?? "",
            deletedAt: iso(row.deletedAt as Date | null),
        };
    }
}

function userOf(row: Record<string, unknown>) {
    return {
        id: String(row.id),
        email: String(row.email),
        username: (row.username as string | null) ?? null,
        isOperator: Boolean(row.isOperator),
        passwordHash: String(row.passwordHash),
        displayName: String(row.displayName),
        emailVerifiedAt: iso(row.emailVerifiedAt as Date | null),
        createdAt: iso(row.createdAt as Date) ?? "",
        deletedAt: iso(row.deletedAt as Date | null),
    };
}

function passkeyOf(row: Record<string, unknown>): PasskeyRow {
    return {
        id: String(row.id),
        userId: String(row.user_id),
        name: String(row.name),
        publicKey: row.public_key as Uint8Array,
        algorithm: Number(row.algorithm),
        signCount: Number(row.sign_count),
        transports: row.transports as string[],
        createdAt: iso(row.created_at as Date) ?? "",
        lastUsedAt: iso(row.last_used_at as Date | null),
    };
}

function tripOf(row: Record<string, unknown>) {
    return {
        id: String(row.id),
        userId: String(row.user_id),
        folderId: (row.folder_id as string | null) ?? null,
        title: String(row.title ?? ""),
        startedAt: iso(row.started_at as Date | null),
        endedAt: iso(row.ended_at as Date | null),
        distanceM: num(row.distance_m),
        avgSpeedMps: num(row.avg_speed_mps),
        maxSpeedMps: num(row.max_speed_mps),
        startLabel: (row.start_label as string | null) ?? null,
        endLabel: (row.end_label as string | null) ?? null,
        notes: String(row.notes ?? ""),
        eventCount: num(row.event_count) ?? 0,
        createdAt: iso(row.created_at as Date) ?? "",
        updatedAt: iso(row.updated_at as Date) ?? "",
        deletedAt: iso(row.deleted_at as Date | null),
    };
}

function noteOf(row: Record<string, unknown>) {
    return {
        id: String(row.id),
        userId: String(row.userId),
        assetId: (row.assetId as string | null) ?? null,
        tripId: (row.tripId as string | null) ?? null,
        body: String(row.body),
        createdAt: iso(row.createdAt as Date) ?? "",
        updatedAt: iso(row.updatedAt as Date) ?? "",
    };
}

function shareOf(row: Record<string, unknown>) {
    return {
        id: String(row.id),
        userId: String(row.userId),
        assetId: (row.assetId as string | null) ?? null,
        tripId: (row.tripId as string | null) ?? null,
        tokenHash: String(row.tokenHash),
        passwordHash: (row.passwordHash as string | null) ?? null,
        expiresAt: iso(row.expiresAt as Date | null),
        revokedAt: iso(row.revokedAt as Date | null),
        allowDownload: Boolean(row.allowDownload),
        createdAt: iso(row.createdAt as Date) ?? "",
    };
}

function jobOf(row: Record<string, unknown>): JobRow {
    return {
        id: String(row.id),
        userId: String(row.userId),
        assetId: String(row.assetId),
        kind: String(row.kind),
        status: row.status as JobRow["status"],
        attempts: num(row.attempts) ?? 0,
        maxAttempts: num(row.maxAttempts) ?? 5,
        runAfter: iso(row.runAfter as Date) ?? "",
        lockedAt: iso(row.lockedAt as Date | null),
        lockedBy: (row.lockedBy as string | null) ?? null,
        lastError: (row.lastError as string | null) ?? null,
        payload: row.payload ?? {},
    };
}

function asJson(value: unknown): postgres.JSONValue {
    if (value == null) return {};
    return value as postgres.JSONValue;
}

function asPoints(value: unknown): import("./types.js").GpsPoint[] {
    if (!Array.isArray(value)) return [];
    const points: import("./types.js").GpsPoint[] = [];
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
        if (typeof row.lat !== "number" || typeof row.lon !== "number" || typeof row.t !== "number") continue;
        const point: import("./types.js").GpsPoint = { lat: row.lat, lon: row.lon, t: row.t };
        if (typeof row.speedMps === "number" && Number.isFinite(row.speedMps)) point.speedMps = row.speedMps;
        if (typeof row.bearingDeg === "number" && Number.isFinite(row.bearingDeg)) point.bearingDeg = row.bearingDeg;
        if (typeof row.accelXg === "number" && Number.isFinite(row.accelXg)) point.accelXg = row.accelXg;
        if (typeof row.accelYg === "number" && Number.isFinite(row.accelYg)) point.accelYg = row.accelYg;
        if (typeof row.accelZg === "number" && Number.isFinite(row.accelZg)) point.accelZg = row.accelZg;
        points.push(point);
    }
    return points;
}

const PLATE = `
    r.id,
    r.user_id AS "userId",
    r.asset_id AS "assetId",
    r.number,
    r.country,
    r.city,
    r.confidence,
    r.start_sec AS "startSec",
    r.end_sec AS "endSec",
    r.box_x AS "boxX",
    r.box_y AS "boxY",
    r.box_w AS "boxW",
    r.box_h AS "boxH",
    r.auto_number AS "autoNumber",
    r.auto_country AS "autoCountry",
    r.auto_city AS "autoCity",
    r.auto_confidence AS "autoConfidence",
    r.country_code AS "countryCode",
    r.region_code AS "regionCode",
    r.region_name AS "regionName",
    r.parent_region AS "parentRegion",
    r.is_active_code AS "isActiveCode",
    r.raw_plate AS "rawPlate",
    r.track_id AS "trackId",
    r.box_history AS "boxHistory",
    r.auto_region AS "autoRegion",
    r.corrected,
    r.created_at AS "createdAt",
    r.updated_at AS "updatedAt"
`;

/** Held until commit, so a deletion and a re-read of one recording never interleave. */
async function lockPlates(tx: postgres.TransactionSql, assetId: string): Promise<void> {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`plates:${assetId}`}, 0))`;
}

function suppressionRow(row: Record<string, unknown>): PlateSuppression {
    return {
        id: String(row.id),
        userId: String(row.userId),
        assetId: String(row.assetId),
        texts: Array.isArray(row.texts) ? row.texts.filter((text): text is string => typeof text === "string") : [],
        startSec: num(row.startSec) ?? 0,
        endSec: num(row.endSec) ?? 0,
        boxX: num(row.boxX) ?? 0,
        boxY: num(row.boxY) ?? 0,
        boxW: num(row.boxW) ?? 0,
        boxH: num(row.boxH) ?? 0,
        boxHistory: Array.isArray(row.boxHistory) ? (row.boxHistory as PlateBoxSample[]) : [],
        hasLocation: Boolean(row.hasLocation),
        createdAt: iso(row.createdAt as Date) ?? "",
    };
}

function plateOf(row: Record<string, unknown>): PlateReadingRow {
    return {
        id: String(row.id),
        userId: String(row.userId),
        assetId: String(row.assetId),
        number: String(row.number),
        country: (row.country as string | null) ?? null,
        city: (row.city as string | null) ?? null,
        confidence: num(row.confidence) ?? 0,
        startSec: num(row.startSec) ?? 0,
        endSec: num(row.endSec) ?? 0,
        boxX: num(row.boxX) ?? 0,
        boxY: num(row.boxY) ?? 0,
        boxW: num(row.boxW) ?? 0,
        boxH: num(row.boxH) ?? 0,
        autoNumber: String(row.autoNumber),
        autoCountry: (row.autoCountry as string | null) ?? null,
        autoCity: (row.autoCity as string | null) ?? null,
        autoConfidence: num(row.autoConfidence) ?? 0,
        countryCode: (row.countryCode as string | null) ?? null,
        regionCode: (row.regionCode as string | null) ?? null,
        regionName: (row.regionName as string | null) ?? null,
        parentRegion: (row.parentRegion as string | null) ?? null,
        isActiveCode: (row.isActiveCode as boolean | null) ?? null,
        rawPlate: (row.rawPlate as string | null) ?? null,
        trackId: (row.trackId as string | null) ?? null,
        boxHistory: Array.isArray(row.boxHistory) ? (row.boxHistory as PlateBoxSample[]) : [],
        autoRegion: pickRegion((row.autoRegion as Partial<PlateRegionFields> | null) ?? {}),
        corrected: Boolean(row.corrected),
        createdAt: iso(row.createdAt as Date) ?? "",
        updatedAt: iso(row.updatedAt as Date) ?? "",
    };
}

function asDocument(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const document: Record<string, string> = {};
    for (const [key, item] of Object.entries(value)) {
        if (typeof item === "string") document[key] = item;
    }
    return document;
}
