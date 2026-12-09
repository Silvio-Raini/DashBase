-- Which worker extraction wrote the track. 0 means positions only, from
-- before measured speed and bearing were stored; the worker re-reads those.
ALTER TABLE gps_tracks
    ADD COLUMN telemetry_version smallint NOT NULL DEFAULT 0;
