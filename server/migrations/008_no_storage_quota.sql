-- Accounts have no storage limit; NULL means unlimited. The API does not read
-- this column. It stays because the previous release still selects it while a
-- deployment or a rollback runs that release against this schema.
ALTER TABLE users
    ALTER COLUMN storage_quota_bytes DROP DEFAULT,
    ALTER COLUMN storage_quota_bytes DROP NOT NULL;

UPDATE users SET storage_quota_bytes = NULL;
