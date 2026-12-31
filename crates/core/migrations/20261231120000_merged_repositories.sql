-- The repository this one was merged into: what still names this one, such
-- as an agent that gives the old name, goes there.
ALTER TABLE repos ADD COLUMN merged_into INTEGER REFERENCES repos(id) ON DELETE SET NULL;
