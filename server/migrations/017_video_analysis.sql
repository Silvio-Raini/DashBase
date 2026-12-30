-- Objects and road markings found in a recording. `frames` holds one entry per
-- sampled moment with its categories; empty categories are left out. An empty
-- list records that the analysis found nothing. `origin` is `import` for an
-- analysis the owner supplied, which automatic runs do not replace.
CREATE TABLE video_analyses (
    asset_id uuid PRIMARY KEY REFERENCES media_assets (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    origin text NOT NULL CHECK (origin IN ('auto', 'import')),
    version smallint NOT NULL,
    fps double precision NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    frames jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX video_analyses_user ON video_analyses (user_id);
