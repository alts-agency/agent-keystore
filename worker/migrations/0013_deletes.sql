-- The owner's order to delete a file key: the laptop removes the files, so it is handed the places as they were when he pressed,
-- once and for 5 minutes. `state` is open, done or failed; an open order past `expires_at` is out of time.
CREATE TABLE IF NOT EXISTS deletes (
  id         TEXT PRIMARY KEY,
  secret_id  TEXT NOT NULL REFERENCES secrets(id),
  places     TEXT NOT NULL,
  actor      TEXT NOT NULL,
  at         TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state      TEXT NOT NULL DEFAULT 'open',
  error      TEXT
);
CREATE INDEX IF NOT EXISTS deletes_by_secret ON deletes (secret_id, state);
