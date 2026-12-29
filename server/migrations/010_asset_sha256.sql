-- Lookup for a signed-in user's stored originals by content hash. Duplicates
-- already in a library stay; new uploads compare against this index.
CREATE INDEX media_user_sha256 ON media_assets (user_id, sha256)
    WHERE deleted_at IS NULL AND sha256 IS NOT NULL;
