-- A test belongs to a file, not to its key: dev and prod of one name can hold different values. Only adds and copies,
-- so the old Worker runs beside it. A Cloudflare place leaves both empty: its test stands in secret_envs.
ALTER TABLE places ADD COLUMN test_state TEXT;
ALTER TABLE places ADD COLUMN test_at TEXT;

-- A file key's verdict moves to its file when it has one. With several nobody knows which was tested: they stay empty.
UPDATE places
   SET test_state = (SELECT s.test_state FROM secrets s WHERE s.id = places.secret_id),
       test_at = (SELECT s.test_at FROM secrets s WHERE s.id = places.secret_id)
 WHERE machine <> 'cloudflare'
   AND secret_id IN (SELECT id FROM secrets WHERE where_kind = 'file' AND deleted_at IS NULL AND test_state IN ('works', 'refused', 'no_answer'))
   AND (SELECT COUNT(*) FROM places o WHERE o.secret_id = places.secret_id AND o.machine <> 'cloudflare') = 1;
