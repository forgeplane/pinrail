-- When the person pinned the session, or NULL. Pinned sessions are listed
-- first, in the order they were pinned, and archiving a session unpins it.
-- A nullable column, which ADD COLUMN appends without a rebuild.
ALTER TABLE sessions ADD COLUMN pinned_at TEXT;
