-- What the daily look on Cloudflare found for a Cloudflare place; no other place has any of it. Only adds, so the old
-- Worker runs beside it.
-- `there` or `gone`; null: never found out, or the name there is not known.
ALTER TABLE places ADD COLUMN on_cloudflare TEXT;
-- When that outcome was found, or when the save that made it `there` landed.
ALTER TABLE places ADD COLUMN on_cloudflare_at TEXT;
-- When Cloudflare was last asked, answer or not: it holds the 20 hours.
ALTER TABLE places ADD COLUMN cloudflare_asked_at TEXT;
-- The name the key was last found under there.
ALTER TABLE places ADD COLUMN cloudflare_name TEXT;
-- When a delete of it began: it removes the name on Cloudflare before the place leaves this table.
ALTER TABLE places ADD COLUMN cloudflare_delete_at TEXT;
