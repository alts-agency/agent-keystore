-- Values move from a per-Worker secret to Secrets Store, so a value can be duplicated into another app without ever
-- being read. A secret row keeps a label the owner can rename, the provider's own reference (often all a provider gives
-- you), and where a clone came from. Each environment row keeps the store pointer and the binding name.

ALTER TABLE secrets ADD COLUMN label TEXT;
ALTER TABLE secrets ADD COLUMN provider_ref TEXT;
ALTER TABLE secrets ADD COLUMN cloned_from TEXT;

ALTER TABLE secret_envs ADD COLUMN binding TEXT;
ALTER TABLE secret_envs ADD COLUMN store_secret_id TEXT;
ALTER TABLE secret_envs ADD COLUMN store_secret_name TEXT;

-- The stand-in stands in for the whole store too: names and bindings, never values.
CREATE TABLE IF NOT EXISTS mock_store (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  pushed_at  TEXT NOT NULL
);
