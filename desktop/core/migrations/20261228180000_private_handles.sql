-- Whether only the parent can use the handle. Otherwise the other sessions
-- the parent started can use it too.
ALTER TABLE session_handles ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
