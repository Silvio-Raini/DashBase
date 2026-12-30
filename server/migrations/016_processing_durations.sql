-- Milliseconds the worker spent on each processing step. NULL or a missing
-- step means the duration is unknown, as for rows processed before it was kept.
ALTER TABLE media_assets
    ADD COLUMN processing_durations jsonb;
