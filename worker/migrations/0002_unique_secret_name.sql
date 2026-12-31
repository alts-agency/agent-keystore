-- Two requests for the same new name used to race between the SELECT and the INSERT. A partial index makes the
-- database the authority, while a deleted name can still be created again.
CREATE UNIQUE INDEX IF NOT EXISTS secrets_live_name ON secrets (app_id, name) WHERE deleted_at IS NULL;
