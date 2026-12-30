-- A chat: a session with no repository, in a folder Pinrail made for it.
ALTER TABLE sessions ADD COLUMN chat INTEGER NOT NULL DEFAULT 0;
