-- Which Cloudflare account a pushed key's Worker is in: with the Worker (`where_at`) and `cloudflare_name` it says which
-- secret holds the key. Only a computer's own Keystore writes it. Only adds, so the old Worker runs beside it.
ALTER TABLE places ADD COLUMN cloudflare_account TEXT;
