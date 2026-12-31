-- Camera facing of a stored distance estimate. Existing rows are front.
ALTER TABLE following_distances
    ADD COLUMN facing text NOT NULL DEFAULT 'front';
