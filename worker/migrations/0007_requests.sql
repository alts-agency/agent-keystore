-- Key requests and places. A request is one key an agent asks the owner for; a place is where a copy of a key lives. No
-- value is ever stored here: only its length, its fingerprint and what a test said.

CREATE TABLE IF NOT EXISTS requests (
  id           TEXT PRIMARY KEY,
  app_id       TEXT NOT NULL REFERENCES apps(id),
  key          TEXT NOT NULL,
  why          TEXT,
  steps        TEXT NOT NULL DEFAULT '[]',
  env          TEXT NOT NULL,
  where_to     TEXT NOT NULL,
  provider     TEXT,
  provider_page TEXT,
  paid         INTEGER NOT NULL DEFAULT 0,
  cost         TEXT,
  place        TEXT,
  asked_by     TEXT,
  asked_at     TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  state        TEXT NOT NULL,
  progress     TEXT,
  result       TEXT,
  error        TEXT,
  updated_at   TEXT NOT NULL,
  dismissed_at TEXT
);
CREATE INDEX IF NOT EXISTS requests_by_state ON requests (state, asked_at);

CREATE TABLE IF NOT EXISTS places (
  id         TEXT PRIMARY KEY,
  secret_id  TEXT NOT NULL REFERENCES secrets(id),
  kind       TEXT NOT NULL,
  where_at   TEXT NOT NULL,
  machine    TEXT NOT NULL,
  env        TEXT NOT NULL,
  fingerprint TEXT,
  checked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS places_one ON places (secret_id, kind, where_at, machine, env);

-- A key that lives only in files is a secrets row with no secret_envs; these say what kind of key it is.
ALTER TABLE secrets ADD COLUMN where_kind TEXT NOT NULL DEFAULT 'cloudflare';
ALTER TABLE secrets ADD COLUMN paid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE secrets ADD COLUMN env TEXT;

-- Every Cloudflare binding that is live today is a place: the Worker script, or the Pages project. A UAT binding
-- keeps its own script name and reads as dev.
INSERT OR IGNORE INTO places (id, secret_id, kind, where_at, machine, env, fingerprint, checked_at)
  SELECT 'plc_' || lower(hex(randomblob(8))), s.id,
         CASE a.kind WHEN 'pages' THEN 'pages' ELSE 'worker' END,
         CASE WHEN a.kind = 'pages' OR e.env = 'prod' THEN a.worker ELSE a.worker || '-' || e.env END,
         'cloudflare',
         CASE e.env WHEN 'prod' THEN 'prod' ELSE 'dev' END,
         s.fingerprint,
         e.pushed_at
    FROM secret_envs e
    JOIN secrets s ON s.id = e.secret_id
    JOIN apps a ON a.id = s.app_id
   WHERE e.state = 'in_cloudflare' AND s.deleted_at IS NULL;
