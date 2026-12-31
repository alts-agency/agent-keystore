-- A replace is a group of requests, one per environment that holds the key. All additive, so the old Worker
-- runs beside it: it names none of these, and its rows are `new`, ticked and in no group.
ALTER TABLE requests ADD COLUMN group_id TEXT;
ALTER TABLE requests ADD COLUMN kind TEXT NOT NULL DEFAULT 'new';
-- 0: the owner left this place out (or the agent did not tick it): it keeps the current key.
ALTER TABLE requests ADD COLUMN ticked INTEGER NOT NULL DEFAULT 1;
-- 1: a newer ask took this group over: what still runs in it may finish, nothing in it is saved or tried again.
ALTER TABLE requests ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS requests_by_group ON requests (group_id);
