-- An app is a Worker family or a Cloudflare Pages project. For a Pages app the column `worker` holds the project's name.
ALTER TABLE apps ADD COLUMN kind TEXT NOT NULL DEFAULT 'worker';

-- The log also records that an agent registered an app, and that line has no environment: the column may be empty.
CREATE TABLE pushes_next (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  secret_id   TEXT,
  name        TEXT NOT NULL,
  app_name    TEXT NOT NULL,
  env         TEXT,
  action      TEXT NOT NULL,
  state       TEXT NOT NULL,
  detail      TEXT,
  actor       TEXT NOT NULL,
  at          TEXT NOT NULL
);
INSERT INTO pushes_next (id, secret_id, name, app_name, env, action, state, detail, actor, at)
  SELECT id, secret_id, name, app_name, env, action, state, detail, actor, at FROM pushes;
DROP TABLE pushes;
ALTER TABLE pushes_next RENAME TO pushes;
CREATE INDEX IF NOT EXISTS pushes_recent ON pushes (at DESC);
