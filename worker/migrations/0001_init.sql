-- Keystore's whole database: three tables and a log. No values, ever — a value is pushed to Cloudflare and dropped.

CREATE TABLE IF NOT EXISTS apps (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  worker      TEXT NOT NULL,
  repo        TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secrets (
  id                   TEXT PRIMARY KEY,
  app_id               TEXT NOT NULL REFERENCES apps(id),
  name                 TEXT NOT NULL,
  provider             TEXT,
  details              TEXT,
  preview              TEXT NOT NULL,
  fingerprint          TEXT NOT NULL,
  length               INTEGER NOT NULL,
  state                TEXT NOT NULL,
  pushed_at            TEXT,
  replaced_at          TEXT,
  previous_fingerprint TEXT,
  deleted_at           TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secret_envs (
  secret_id  TEXT NOT NULL REFERENCES secrets(id),
  env        TEXT NOT NULL,
  state      TEXT NOT NULL,
  pushed_at  TEXT,
  PRIMARY KEY (secret_id, env)
);

CREATE TABLE IF NOT EXISTS pushes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  secret_id   TEXT,
  name        TEXT NOT NULL,
  app_name    TEXT NOT NULL,
  env         TEXT NOT NULL,
  action      TEXT NOT NULL,
  state       TEXT NOT NULL,
  detail      TEXT,
  actor       TEXT NOT NULL,
  at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS secrets_by_app ON secrets (app_id, name);
CREATE INDEX IF NOT EXISTS pushes_recent ON pushes (at DESC);

-- Until a Cloudflare token is configured, pushes land here: the same names a real Worker would hold, so the
-- console and its checks work end to end without touching an account.
CREATE TABLE IF NOT EXISTS mock_bindings (
  script     TEXT NOT NULL,
  name       TEXT NOT NULL,
  pushed_at  TEXT NOT NULL,
  PRIMARY KEY (script, name)
);
