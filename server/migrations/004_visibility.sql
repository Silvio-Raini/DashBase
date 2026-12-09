ALTER TABLE media_assets
    ADD COLUMN visibility text NOT NULL DEFAULT 'private';

ALTER TABLE media_assets
    ADD CONSTRAINT media_assets_visibility_check
    CHECK (visibility IN ('private', 'unlisted', 'public'));

CREATE INDEX media_assets_public_gallery
    ON media_assets (visibility, status, review_status, recorded_at DESC)
    WHERE deleted_at IS NULL AND visibility = 'public';

ALTER TABLE collections
    ADD COLUMN visibility text NOT NULL DEFAULT 'private';

ALTER TABLE collections
    ADD CONSTRAINT collections_visibility_check
    CHECK (visibility IN ('private', 'unlisted', 'public'));

CREATE INDEX collections_public_gallery
    ON collections (visibility, name)
    WHERE visibility = 'public';
