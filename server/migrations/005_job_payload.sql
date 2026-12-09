ALTER TABLE processing_jobs
    ADD COLUMN payload jsonb NOT NULL DEFAULT '{}'::jsonb;
