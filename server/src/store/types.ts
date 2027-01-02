export type AssetStatus = "uploading" | "processing" | "ready" | "failed";
export type AssetKind = "original" | "export" | "poster" | "sidecar";
export type ReviewStatus = "pending" | "approved";
export type Visibility = "private" | "unlisted" | "public";

/** Processing steps of an uploaded recording, in the order they are shown. */
export const PROCESSING_STEPS = ["probe", "poster", "gps", "playback", "plates", "distance", "analysis"] as const;
export type ProcessingStep = (typeof PROCESSING_STEPS)[number];
/** `skipped` means the step does not apply to this file. */
export type ProcessingStepState = "waiting" | "running" | "retrying" | "done" | "skipped" | "failed";
export type ProcessingSteps = Partial<Record<ProcessingStep, ProcessingStepState>>;
/** Milliseconds the worker spent on each step. */
export type ProcessingDurations = Partial<Record<ProcessingStep, number>>;

/** Files a browser still has queued for one upload batch. */
export interface UploadBatchRow {
    userId: string;
    batchId: string;
    expected: string[];
    expiresAt: string;
}

export interface GpsPoint {
    lat: number;
    lon: number;
    t: number;
    /** Camera-measured speed; absent when the format has none. */
    speedMps?: number;
    bearingDeg?: number;
    /** Gravity-removed accelerometer, when the recording or clip track carries one. */
    accelXg?: number;
    accelYg?: number;
    accelZg?: number;
}

export interface UserRow {
    id: string;
    email: string;
    /** Null until an account from before usernames chooses one. */
    username: string | null;
    /** The one account that can sign in. */
    isOperator: boolean;
    passwordHash: string;
    displayName: string;
    emailVerifiedAt: string | null;
    createdAt: string;
    deletedAt: string | null;
}

/** Login values can be replaced but not cleared, so null is not part of a patch. */
export interface UserPatch {
    email?: string;
    username?: string;
    displayName?: string;
    passwordHash?: string;
}

export interface PasskeyRow {
    /** Credential id, base64url. */
    id: string;
    userId: string;
    name: string;
    /** SubjectPublicKeyInfo, DER. */
    publicKey: Uint8Array;
    /** COSE algorithm identifier. */
    algorithm: number;
    signCount: number;
    transports: string[];
    createdAt: string;
    lastUsedAt: string | null;
}

export interface PasskeyChallengeRow {
    challengeHash: string;
    purpose: "register" | "login";
    userId: string | null;
    expiresAt: string;
}

export interface SessionRow {
    id: string;
    userId: string;
    tokenHash: string;
    userAgent: string | null;
    ip: string | null;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    revokedAt: string | null;
}

export interface AssetRow {
    id: string;
    userId: string;
    folderId: string | null;
    tripId: string | null;
    parentAssetId: string | null;
    kind: AssetKind;
    filename: string;
    contentType: string;
    byteSize: number;
    sha256: string | null;
    storageKey: string;
    posterStorageKey: string | null;
    /** Lighter streaming copy; null until the worker made one or when the original is light enough. */
    playbackStorageKey: string | null;
    playbackByteSize: number | null;
    status: AssetStatus;
    /** While `processing`, a set error marks a failed check that waits for the other cameras. */
    error: string | null;
    /** Absent or null when the asset was not processed with tracked steps. */
    processingSteps?: ProcessingSteps | null;
    /** Absent or null when no duration was measured. */
    processingDurations?: ProcessingDurations | null;
    durationSec: number | null;
    width: number | null;
    height: number | null;
    recordedAt: string | null;
    cameraLabel: string | null;
    channel: string | null;
    hasGps: boolean;
    distanceM: number | null;
    maxSpeedMps: number | null;
    reviewStatus: ReviewStatus;
    description: string;
    overlay: unknown;
    batchId: string | null;
    visibility: Visibility;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
}

export interface UploadRow {
    id: string;
    userId: string;
    assetId: string;
    s3UploadId: string;
    partSize: number;
    byteSize: number;
    status: "open" | "completed" | "aborted";
    createdAt: string;
    expiresAt: string;
    completedAt: string | null;
}

export interface UploadPartRow {
    partNumber: number;
    etag: string;
    size: number;
}

export interface TripRow {
    id: string;
    userId: string;
    folderId: string | null;
    title: string;
    startedAt: string | null;
    endedAt: string | null;
    distanceM: number | null;
    avgSpeedMps: number | null;
    maxSpeedMps: number | null;
    startLabel: string | null;
    endLabel: string | null;
    notes: string;
    eventCount: number;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
}

export interface FolderRow {
    id: string;
    userId: string;
    parentId: string | null;
    name: string;
    createdAt: string;
}

export interface CollectionRow {
    id: string;
    userId: string;
    name: string;
    visibility: Visibility;
    createdAt: string;
}

export interface ShareRow {
    id: string;
    userId: string;
    assetId: string | null;
    tripId: string | null;
    tokenHash: string;
    passwordHash: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    allowDownload: boolean;
    createdAt: string;
}

export interface ProjectRow {
    id: string;
    userId: string;
    tripId: string | null;
    title: string;
    state: unknown;
    assetIds: string[];
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
}

export interface NoteRow {
    id: string;
    userId: string;
    assetId: string | null;
    tripId: string | null;
    body: string;
    createdAt: string;
    updatedAt: string;
}

export interface JobRow {
    id: string;
    userId: string;
    assetId: string;
    kind: string;
    status: "queued" | "running" | "succeeded" | "failed";
    attempts: number;
    maxAttempts: number;
    runAfter: string;
    lockedAt: string | null;
    lockedBy: string | null;
    lastError: string | null;
    /** Job-kind specific input, e.g. the cut range and blur boxes of a render. */
    payload?: unknown;
}

export interface NotificationRow {
    id: string;
    userId: string;
    kind: string;
    payload: unknown;
    readAt: string | null;
    createdAt: string;
}

export type {
    AutomaticPlateReading,
    ManualPlateReading,
    PlateCorrection,
    PlateReader,
    PlateReadingRow,
    PlateSuppression,
} from "../plates/types.js";

export interface AssetListQuery {
    q?: string;
    sort?: "created" | "recorded" | "name" | "size";
    order?: "asc" | "desc";
    favorite?: boolean;
    status?: AssetStatus;
    folderId?: string;
    tripId?: string;
    collectionId?: string;
    channel?: string;
    review?: ReviewStatus;
    kind?: AssetKind;
    surface?: "library" | "pending";
}

export interface Summary {
    /** Approved library entries after capture-group collapse. */
    videos: number;
    bytes: number;
    trips: number;
    favorites: number;
    recent: AssetRow[];
    /** Completed original uploads (processing, ready or failed), capture groups collapsed. */
    uploaded: number;
    pending: number;
    processing: number;
    failed: number;
    /** Sum of visible library durations; missing durations count as 0. */
    durationSec: number;
    /** Mean of known visible durations; null when none are known. */
    averageDurationSec: number | null;
    /** Sum of visible GPS distance on preferred library cameras; null without any distance. */
    distanceM: number | null;
    withGps: number;
    playlists: number;
    /** Cities and countries visited on approved library routes. */
    routePlaces: import("../places/rank.js").PlaceRanking;
    /** Cities and countries from recognized plates. Never includes a plate number. */
    platePlaces: import("../places/rank.js").PlaceRanking;
}

export interface NewAsset {
    id: string;
    userId: string;
    filename: string;
    contentType: string;
    byteSize: number;
    storageKey: string;
    kind: AssetKind;
    folderId?: string | null;
    tripId?: string | null;
    parentAssetId?: string | null;
    batchId?: string | null;
}

type VehicleAnalysis = import("../following-distance/estimate.js").VehicleAnalysis;

type StoredAnalysis = import("../video-analysis/types.js").StoredAnalysis;

export interface Store {
    /** Throws `email_taken`, or `setup_done` for a second operator. */
    insertUser(input: {
        id: string;
        email: string;
        username: string | null;
        isOperator: boolean;
        passwordHash: string;
        displayName: string;
        createdAt: string;
    }): Promise<UserRow>;
    /** Null until the first visitor creates the account. */
    findOperator(): Promise<UserRow | null>;
    findUserByEmail(email: string): Promise<UserRow | null>;
    findUserById(id: string): Promise<UserRow | null>;
    /** Throws `email_taken` when another account holds the email. */
    updateUser(id: string, patch: UserPatch): Promise<void>;
    deleteUser(id: string): Promise<void>;

    insertSession(row: SessionRow): Promise<void>;
    findSessionByHash(tokenHash: string): Promise<SessionRow | null>;
    touchSession(id: string, at: string): Promise<void>;
    revokeSession(userId: string, sessionId: string, at: string): Promise<boolean>;
    revokeOtherSessions(userId: string, keepSessionId: string, at: string): Promise<void>;
    listSessions(userId: string): Promise<SessionRow[]>;

    /** False when the credential is already registered. */
    insertPasskey(row: PasskeyRow): Promise<boolean>;
    listPasskeys(userId: string): Promise<PasskeyRow[]>;
    findPasskey(id: string): Promise<PasskeyRow | null>;
    markPasskeyUsed(id: string, signCount: number, at: string): Promise<void>;
    deletePasskey(userId: string, id: string): Promise<boolean>;
    /** Stores a challenge and drops the expired ones. */
    insertPasskeyChallenge(row: PasskeyChallengeRow, now: string): Promise<void>;
    /** Removes the challenge, so each one answers a single request. */
    takePasskeyChallenge(
        challengeHash: string,
        purpose: PasskeyChallengeRow["purpose"],
        now: string,
    ): Promise<PasskeyChallengeRow | null>;

    insertEmailToken(input: {
        id: string;
        userId: string;
        purpose: "verify" | "reset";
        tokenHash: string;
        expiresAt: string;
    }): Promise<void>;
    takeEmailToken(tokenHash: string, purpose: "verify" | "reset", now: string): Promise<{ userId: string } | null>;

    insertAsset(input: NewAsset & { createdAt: string }): Promise<AssetRow>;
    listAssets(userId: string, query: AssetListQuery): Promise<AssetRow[]>;
    getAsset(userId: string, id: string): Promise<AssetRow | null>;
    getAssetById(id: string): Promise<AssetRow | null>;
    /**
     * Another original of this user with the same stored hash. Processing and
     * ready copies count; a still-uploading row has no hash yet.
     */
    findOriginalBySha256(userId: string, sha256: string, exceptAssetId: string): Promise<AssetRow | null>;
    updateAsset(id: string, patch: Partial<AssetRow>, at: string): Promise<void>;
    softDeleteAsset(userId: string, id: string, at: string): Promise<AssetRow | null>;
    usageBytes(userId: string): Promise<number>;
    storageKeysForUser(userId: string): Promise<string[]>;

    insertUpload(row: UploadRow): Promise<void>;
    getUpload(userId: string, id: string): Promise<UploadRow | null>;
    listOpenUploads(userId: string, now: string): Promise<UploadRow[]>;
    savePart(uploadId: string, part: UploadPartRow): Promise<void>;
    listParts(uploadId: string): Promise<UploadPartRow[]>;
    markUpload(id: string, status: "completed" | "aborted", at: string): Promise<void>;
    /**
     * With `sha256`, stores that hash and commits only when no other original
     * of the user has it. Check and commit are one step, so of several copies
     * completing together exactly one is kept.
     */
    commitUpload(userId: string, uploadId: string, at: string, sha256?: string): Promise<AssetRow | "duplicate" | null>;
    abortUpload(userId: string, uploadId: string, at: string): Promise<UploadRow | null>;
    listExpiredUploads(now: string): Promise<UploadRow[]>;

    insertTrip(row: TripRow): Promise<void>;
    listTrips(userId: string): Promise<TripRow[]>;
    getTrip(userId: string, id: string): Promise<TripRow | null>;
    updateTrip(userId: string, id: string, patch: Partial<TripRow>, at: string): Promise<TripRow | null>;
    softDeleteTrip(userId: string, id: string, at: string): Promise<boolean>;

    insertFolder(row: FolderRow): Promise<void>;
    listFolders(userId: string): Promise<FolderRow[]>;
    deleteFolder(userId: string, id: string): Promise<boolean>;

    insertCollection(row: CollectionRow): Promise<void>;
    listCollections(userId: string): Promise<CollectionRow[]>;
    getCollection(userId: string, id: string): Promise<CollectionRow | null>;
    getCollectionById(id: string): Promise<CollectionRow | null>;
    updateCollection(
        userId: string,
        id: string,
        patch: Partial<Pick<CollectionRow, "name" | "visibility">>,
    ): Promise<CollectionRow | null>;
    deleteCollection(userId: string, id: string): Promise<boolean>;
    listCollectionIdsForAsset(userId: string, assetId: string): Promise<string[]>;
    listCollectionAssetIds(collectionId: string): Promise<string[]>;
    addCollectionAsset(userId: string, collectionId: string, assetId: string): Promise<boolean>;
    removeCollectionAsset(userId: string, collectionId: string, assetId: string): Promise<boolean>;
    listPublicGalleryAssets(): Promise<AssetRow[]>;
    listPublicPlaylists(): Promise<CollectionRow[]>;
    listPublicPlaylistAssets(collectionId: string): Promise<AssetRow[]>;

    setFavorite(userId: string, assetId: string, on: boolean, at: string): Promise<boolean>;
    replaceTags(userId: string, assetId: string, names: string[]): Promise<string[]>;
    tagsForAsset(userId: string, assetId: string): Promise<string[]>;

    insertNote(row: NoteRow): Promise<void>;
    listNotes(userId: string, filter: { assetId?: string; tripId?: string }): Promise<NoteRow[]>;
    updateNote(userId: string, id: string, body: string, at: string): Promise<NoteRow | null>;
    deleteNote(userId: string, id: string): Promise<boolean>;

    insertProject(row: ProjectRow): Promise<void>;
    listProjects(userId: string): Promise<ProjectRow[]>;
    getProject(userId: string, id: string): Promise<ProjectRow | null>;
    updateProject(
        userId: string,
        id: string,
        patch: { title?: string; state?: unknown; assetIds?: string[]; tripId?: string | null },
        at: string,
    ): Promise<ProjectRow | null>;
    softDeleteProject(userId: string, id: string, at: string): Promise<boolean>;

    insertShare(row: ShareRow): Promise<void>;
    listShares(userId: string): Promise<ShareRow[]>;
    findShareByHash(tokenHash: string): Promise<ShareRow | null>;
    revokeShare(userId: string, id: string, at: string): Promise<boolean>;

    upsertGpsSummary(input: {
        id: string;
        userId: string;
        assetId: string;
        pointCount: number;
        startedAt: string | null;
        endedAt: string | null;
        distanceM: number | null;
        maxSpeedMps: number | null;
        createdAt: string;
        points?: GpsPoint[];
        /** Set by the worker extraction; other writers leave 0. */
        telemetryVersion?: number;
    }): Promise<void>;
    gpsPoints(assetId: string): Promise<GpsPoint[]>;
    listPlateReadings(userId: string, assetId: string): Promise<import("../plates/types.js").PlateReadingRow[]>;
    listOwnerPlateReadings(userId: string): Promise<import("../plates/types.js").PlateReadingRow[]>;
    replaceAutomaticPlateReadings(
        userId: string,
        assetId: string,
        readings: import("../plates/types.js").AutomaticPlateReading[],
        version: number,
        at: string,
    ): Promise<void>;
    /** Corrects the reading and every other sighting of the same plate in its recording. */
    correctPlateReading(
        userId: string,
        readingId: string,
        patch: import("../plates/types.js").PlateCorrection,
        at: string,
    ): Promise<import("../plates/types.js").PlateReadingRow | null>;
    /**
     * Removes the reading and every other sighting of the same plate in its
     * recording, and keeps later re-reads from adding them again. Returns the
     * removed ids; empty when the reading is not in that recording.
     */
    deletePlateReading(userId: string, assetId: string, readingId: string, at: string): Promise<string[]>;
    insertManualPlateReading(
        userId: string,
        assetId: string,
        reading: import("../plates/types.js").ManualPlateReading,
        at: string,
    ): Promise<import("../plates/types.js").PlateReadingRow | null>;
    listVideosNeedingPlates(platesVersion: number): Promise<AssetRow[]>;
    putFollowingDistance(
        userId: string,
        assetId: string,
        analysis: VehicleAnalysis,
        version: number,
        at: string,
    ): Promise<void>;
    /** Empty lists when the recording has no analysis. */
    followingDistance(userId: string, assetId: string): Promise<VehicleAnalysis>;
    /** Ready originals whose estimate is missing or older than the version of its facing. */
    listVideosNeedingDistance(frontVersion: number, rearVersion?: number): Promise<AssetRow[]>;
    /** An automatic analysis never replaces an imported one. False when nothing was stored. */
    putVideoAnalysis(userId: string, assetId: string, stored: StoredAnalysis, at: string): Promise<boolean>;
    videoAnalysis(userId: string, assetId: string): Promise<StoredAnalysis | null>;
    /** True when there was an analysis to delete. */
    deleteVideoAnalysis(userId: string, assetId: string): Promise<boolean>;
    /** Ready originals without an import whose analysis is missing or older than `version`. */
    listVideosNeedingAnalysis(version: number): Promise<AssetRow[]>;
    listApprovedTracks(userId: string): Promise<{ assetId: string; filename: string; points: GpsPoint[] }[]>;
    /** Ready videos without a track or with one older than `telemetryVersion`. Originals come before their clips. */
    listVideosNeedingGps(telemetryVersion: number): Promise<AssetRow[]>;
    /**
     * Ready videos with a known duration, an examined but empty track and no
     * job of `jobKind` whose payload carries at least `version`. Originals first.
     */
    listVideosNeedingOverlayGps(jobKind: string, version: number): Promise<AssetRow[]>;
    /** Ready videos without a playback copy and without an open job of `jobKind`. */
    listVideosWithoutPlayback(jobKind: string): Promise<AssetRow[]>;
    listVideosMissingRecordedAt(): Promise<AssetRow[]>;
    listVideosMissingChannel(): Promise<AssetRow[]>;
    listVideosMissingPoster(): Promise<AssetRow[]>;
    /** Every uploaded original video of the user, without the limit of `listAssets`. */
    listOriginalVideos(userId: string): Promise<AssetRow[]>;
    assetsInBatch(userId: string, batchId: string): Promise<AssetRow[]>;
    takeAssetTree(userId: string, id: string): Promise<AssetRow[]>;
    getSettings(userId: string): Promise<Record<string, string>>;
    putSettings(userId: string, document: Record<string, string>, at: string): Promise<void>;
    getInstanceSetting(key: string): Promise<string | null>;
    putInstanceSetting(key: string, value: string, at: string): Promise<void>;

    enqueueJob(row: JobRow): Promise<boolean>;
    /**
     * Takes ingest and GPS jobs first, then overlay GPS, playback, plate and
     * distance and analysis jobs of assets still in `processing`, oldest asset first. Backfills come last.
     */
    claimJob(workerId: string, now: string): Promise<JobRow | null>;
    /**
     * Marks the job succeeded. With `workerId`, only while that worker still
     * holds the lock, so a shutdown requeue is not overwritten by a late finish.
     */
    finishJob(id: string, at: string, workerId?: string): Promise<void>;
    /**
     * Records a failure or a retry. With `workerId`, only while that worker
     * still holds the lock.
     */
    failJob(id: string, error: string, at: string, retryAt: string | null, workerId?: string): Promise<void>;
    /** Refreshes a running job lock so a long plate scan is not claimed twice. */
    touchJob(id: string, workerId: string, at: string): Promise<void>;
    requeueStaleJobs(now: string, staleBefore: string): Promise<number>;
    /** Puts running jobs of this worker back in the queue, regardless of lock age. */
    requeueWorkerJobs(workerId: string, now: string): Promise<number>;
    /** Every job of these assets, oldest first. */
    listJobsForAssets(assetIds: string[]): Promise<JobRow[]>;

    /** Assets in `processing`, oldest first; all accounts when `userId` is omitted. */
    listProcessingAssets(userId?: string): Promise<AssetRow[]>;
    /**
     * Replaces the tracked steps, or merges `steps` into them, and stores
     * `durations` in the same write. A merged step without a duration loses
     * its old one. A replace keeps the durations of steps that stay as they are.
     */
    setProcessingSteps(
        id: string,
        steps: ProcessingSteps | null,
        mode: "replace" | "merge",
        durations?: ProcessingDurations,
    ): Promise<void>;
    /**
     * Moves these assets out of `processing` in one write: to `failed` when an
     * error is set, otherwise to `ready`. Returns the rows this call moved.
     */
    releaseProcessingAssets(ids: string[], at: string): Promise<AssetRow[]>;
    /** An empty `expected` list removes the announcement. */
    putUploadBatch(row: UploadBatchRow): Promise<void>;
    getUploadBatch(userId: string, batchId: string, now: string): Promise<UploadBatchRow | null>;

    insertNotification(row: NotificationRow): Promise<void>;
    listNotifications(userId: string): Promise<NotificationRow[]>;
    markNotificationRead(userId: string, id: string, at: string): Promise<boolean>;
    summary(userId: string): Promise<Summary>;
}
