-- Plates the owner deleted. Every later automatic read of the recording drops
-- readings of the same object, whatever reader version produced them.
CREATE TABLE plate_suppressions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
    texts jsonb NOT NULL DEFAULT '[]'::jsonb,
    start_sec double precision NOT NULL,
    end_sec double precision NOT NULL,
    box_x double precision NOT NULL,
    box_y double precision NOT NULL,
    box_w double precision NOT NULL,
    box_h double precision NOT NULL,
    box_history jsonb NOT NULL DEFAULT '[]'::jsonb,
    has_location boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX plate_suppressions_asset ON plate_suppressions (asset_id);
