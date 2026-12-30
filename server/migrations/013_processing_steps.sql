-- Outcome of each processing step of an uploaded recording. NULL for rows
-- processed before steps were tracked; those keep their status.
ALTER TABLE media_assets
    ADD COLUMN processing_steps jsonb;

CREATE INDEX media_processing ON media_assets (created_at)
    WHERE deleted_at IS NULL AND status = 'processing';

CREATE INDEX processing_jobs_asset ON processing_jobs (asset_id, created_at);

-- Files the browser still has queued for an upload batch. A capture waits for
-- its other cameras until they arrive or this announcement expires.
CREATE TABLE upload_batches (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    batch_id uuid NOT NULL,
    expected jsonb NOT NULL DEFAULT '[]'::jsonb,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, batch_id)
);
