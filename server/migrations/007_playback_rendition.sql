-- A lighter H.264 copy for streaming playback. Downloads, cuts and renders
-- keep reading the original.
ALTER TABLE media_assets
    ADD COLUMN playback_storage_key text,
    ADD COLUMN playback_byte_size bigint;
