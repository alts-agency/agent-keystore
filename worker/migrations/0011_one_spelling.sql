-- A Windows path of a place has one spelling, with backslashes: the same file reported with the other one was a second
-- place that kept the old fingerprint. Where both are there the newer check stays, then the rest is rewritten.
DELETE FROM places WHERE where_at GLOB '[A-Za-z]:[\/]*' AND EXISTS (
  SELECT 1 FROM places o
   WHERE o.secret_id = places.secret_id AND o.kind = places.kind AND o.machine = places.machine AND o.env = places.env
     AND o.id <> places.id AND replace(o.where_at, '/', '\') = replace(places.where_at, '/', '\')
     AND (COALESCE(o.checked_at, '') > COALESCE(places.checked_at, '')
          OR (COALESCE(o.checked_at, '') = COALESCE(places.checked_at, '') AND o.id > places.id)));

UPDATE places SET where_at = replace(where_at, '/', '\') WHERE where_at GLOB '[A-Za-z]:[\/]*';
