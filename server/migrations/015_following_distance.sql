-- Estimated distance to the vehicle ahead. `segments` holds only the stretches
-- with a reliable estimate; an empty list records that the analysis found none.
-- `vehicles` holds the paths of all recognized vehicles for the player's overlay.
CREATE TABLE following_distances (
    asset_id uuid PRIMARY KEY REFERENCES media_assets (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    version smallint NOT NULL,
    segments jsonb NOT NULL DEFAULT '[]'::jsonb,
    vehicles jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX following_distances_user ON following_distances (user_id);
