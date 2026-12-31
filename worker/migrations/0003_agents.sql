-- The console has no login of its own, but an agent cannot use Cloudflare Access. A token is the agent's key to one
-- narrow door: create a secret, list the apps it may write to. The plaintext is shown once and only its hash is kept.

CREATE TABLE IF NOT EXISTS agent_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,
  hash         TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);

-- A test is evidence, not a state: it says what the window saw when the value was handed over, and when.
ALTER TABLE secrets ADD COLUMN test_state TEXT;
ALTER TABLE secrets ADD COLUMN test_at TEXT;
ALTER TABLE secrets ADD COLUMN test_detail TEXT;
