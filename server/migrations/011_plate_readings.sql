-- Plate readings from the original recording. A correction stays until the
-- owner releases it; a later automatic re-read replaces only uncorrected rows.
ALTER TABLE media_assets
    ADD COLUMN plates_version smallint NOT NULL DEFAULT 0;

CREATE TABLE plate_readings (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    number text NOT NULL,
    country text,
    city text,
    confidence double precision NOT NULL,
    start_sec double precision NOT NULL,
    end_sec double precision NOT NULL,
    box_x double precision NOT NULL,
    box_y double precision NOT NULL,
    box_w double precision NOT NULL,
    box_h double precision NOT NULL,
    auto_number text NOT NULL,
    auto_country text,
    auto_city text,
    auto_confidence double precision NOT NULL,
    corrected boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX plate_readings_user_number ON plate_readings (user_id, number);
CREATE INDEX plate_readings_asset ON plate_readings (asset_id);
