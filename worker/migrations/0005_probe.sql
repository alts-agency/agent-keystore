-- A check the app can run again: the recipe holds {value} and no value, and the verdict is per environment because
-- each Worker reads its own binding. An app token is scoped to one app: it may read that app's recipes and report
-- what its own binding answered, and nothing else.

ALTER TABLE secrets ADD COLUMN test_recipe TEXT;

ALTER TABLE secret_envs ADD COLUMN test_state TEXT;
ALTER TABLE secret_envs ADD COLUMN test_at TEXT;
ALTER TABLE secret_envs ADD COLUMN test_detail TEXT;

ALTER TABLE agent_tokens ADD COLUMN app_id TEXT;
