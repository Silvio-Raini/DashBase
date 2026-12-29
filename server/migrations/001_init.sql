-- DashBase relational model. Video bytes live in object storage.
-- Every tenant-owned row carries user_id and is queried with it.

CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL,
    password_hash text NOT NULL,
    display_name text NOT NULL DEFAULT '',
    email_verified_at timestamptz,
    storage_quota_bytes bigint NOT NULL DEFAULT 53687091200,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE UNIQUE INDEX users_email_active ON users (email) WHERE deleted_at IS NULL;

CREATE TABLE sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    user_agent text,
    ip text,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);

CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE email_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE folders (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    parent_id uuid REFERENCES folders (id) ON DELETE CASCADE,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX folders_user ON folders (user_id, parent_id);

CREATE TABLE collections (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX collections_user ON collections (user_id);

CREATE TABLE trips (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    folder_id uuid REFERENCES folders (id) ON DELETE SET NULL,
    title text NOT NULL DEFAULT '',
    started_at timestamptz,
    ended_at timestamptz,
    distance_m double precision,
    avg_speed_mps double precision,
    max_speed_mps double precision,
    start_label text,
    end_label text,
    notes text NOT NULL DEFAULT '',
    event_count integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE INDEX trips_user_started ON trips (user_id, started_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE media_assets (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    folder_id uuid REFERENCES folders (id) ON DELETE SET NULL,
    trip_id uuid REFERENCES trips (id) ON DELETE SET NULL,
    parent_asset_id uuid REFERENCES media_assets (id) ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('original', 'export', 'poster', 'sidecar')),
    filename text NOT NULL,
    content_type text NOT NULL,
    byte_size bigint NOT NULL CHECK (byte_size >= 0),
    sha256 text,
    storage_key text NOT NULL UNIQUE,
    poster_storage_key text,
    status text NOT NULL CHECK (status IN ('uploading', 'processing', 'ready', 'failed')),
    error text,
    duration_sec double precision,
    width integer,
    height integer,
    recorded_at timestamptz,
    camera_label text,
    channel text,
    has_gps boolean NOT NULL DEFAULT false,
    distance_m double precision,
    max_speed_mps double precision,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE INDEX media_user_created ON media_assets (user_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX media_user_trip ON media_assets (user_id, trip_id) WHERE deleted_at IS NULL;

CREATE TABLE collection_assets (
    collection_id uuid NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    PRIMARY KEY (collection_id, asset_id)
);

CREATE TABLE upload_sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    s3_upload_id text NOT NULL,
    part_size integer NOT NULL,
    byte_size bigint NOT NULL,
    status text NOT NULL CHECK (status IN ('open', 'completed', 'aborted')),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    completed_at timestamptz
);

CREATE INDEX upload_sessions_user ON upload_sessions (user_id, status);

CREATE TABLE upload_parts (
    upload_session_id uuid NOT NULL REFERENCES upload_sessions (id) ON DELETE CASCADE,
    part_number integer NOT NULL CHECK (part_number > 0),
    etag text NOT NULL,
    size bigint NOT NULL,
    PRIMARY KEY (upload_session_id, part_number)
);

CREATE TABLE tags (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name text NOT NULL,
    UNIQUE (user_id, name)
);

CREATE TABLE asset_tags (
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    tag_id uuid NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (asset_id, tag_id)
);

CREATE TABLE favorites (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, asset_id)
);

CREATE TABLE notes (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid REFERENCES media_assets (id) ON DELETE CASCADE,
    trip_id uuid REFERENCES trips (id) ON DELETE CASCADE,
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (asset_id IS NOT NULL OR trip_id IS NOT NULL)
);

CREATE INDEX notes_user ON notes (user_id, created_at DESC);

CREATE TABLE editor_projects (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    trip_id uuid REFERENCES trips (id) ON DELETE SET NULL,
    title text NOT NULL DEFAULT '',
    state jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE INDEX editor_projects_user ON editor_projects (user_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE editor_project_assets (
    project_id uuid NOT NULL REFERENCES editor_projects (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, asset_id)
);

CREATE TABLE share_links (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid REFERENCES media_assets (id) ON DELETE CASCADE,
    trip_id uuid REFERENCES trips (id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    password_hash text,
    expires_at timestamptz,
    revoked_at timestamptz,
    allow_download boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (
        (asset_id IS NOT NULL AND trip_id IS NULL)
        OR (asset_id IS NULL AND trip_id IS NOT NULL)
    )
);

CREATE INDEX share_links_user ON share_links (user_id, created_at DESC);

CREATE TABLE gps_tracks (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    point_count integer NOT NULL,
    started_at timestamptz,
    ended_at timestamptz,
    distance_m double precision,
    max_speed_mps double precision,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (asset_id)
);

CREATE TABLE trip_events (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    trip_id uuid NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
    asset_id uuid REFERENCES media_assets (id) ON DELETE SET NULL,
    kind text NOT NULL,
    at_utc timestamptz,
    note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX trip_events_trip ON trip_events (trip_id, at_utc);

CREATE TABLE processing_jobs (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    kind text NOT NULL,
    status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    run_after timestamptz NOT NULL DEFAULT now(),
    locked_at timestamptz,
    locked_by text,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX processing_jobs_active_asset
    ON processing_jobs (asset_id, kind)
    WHERE status IN ('queued', 'running');

CREATE INDEX processing_jobs_due ON processing_jobs (run_after) WHERE status = 'queued';

CREATE TABLE notifications (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notifications_user ON notifications (user_id, created_at DESC);
