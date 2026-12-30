-- Origin and track of each plate reading. `auto_region` keeps the automatic
-- region fields so a released correction can restore them.
ALTER TABLE plate_readings
    ADD COLUMN country_code text CHECK (country_code ~ '^[A-Z]{2}$'),
    ADD COLUMN region_code text,
    ADD COLUMN region_name text,
    ADD COLUMN parent_region text,
    ADD COLUMN is_active_code boolean,
    ADD COLUMN raw_plate text,
    ADD COLUMN track_id text,
    ADD COLUMN box_history jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN auto_region jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE plate_readings SET country_code = upper(btrim(country)) WHERE upper(btrim(country)) ~ '^[A-Z]{2}$';
