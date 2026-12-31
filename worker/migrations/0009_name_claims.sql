-- A name is claimed while a create or a copy sends it to Cloudflare, so a second one cannot overwrite the first's
-- store secret. The row is removed when that ends; one left by a Worker that stopped is taken over after 5 minutes.
CREATE TABLE IF NOT EXISTS name_claims (
  app_id TEXT NOT NULL,
  name   TEXT NOT NULL,
  at     TEXT NOT NULL,
  PRIMARY KEY (app_id, name)
);
