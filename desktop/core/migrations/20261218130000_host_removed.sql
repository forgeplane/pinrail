-- A host the person removed keeps its row, so that the sessions and runs
-- that ran on it keep their host. It is left out of the hosts Settings
-- lists, and adding the same destination again makes a new host.
ALTER TABLE hosts ADD COLUMN removed_at TEXT;
