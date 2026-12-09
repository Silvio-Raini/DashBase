ALTER TABLE media_assets
    ADD COLUMN review_status text NOT NULL DEFAULT 'pending',
    ADD COLUMN description text NOT NULL DEFAULT '',
    ADD COLUMN overlay jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN batch_id uuid;

ALTER TABLE media_assets
    ADD CONSTRAINT media_assets_review_status_check
    CHECK (review_status IN ('pending', 'approved'));

CREATE INDEX media_assets_review ON media_assets (user_id, review_status, created_at DESC);

ALTER TABLE gps_tracks
    ADD COLUMN points jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE user_settings (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    document jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
);

UPDATE media_assets
SET review_status = 'approved'
WHERE status = 'ready' AND kind IN ('original', 'export');
