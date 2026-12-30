-- What a session is: `session`, or `chat` for one with no repository, in a
-- folder Pinrail made for it. The core checks the kinds, so that a new one
-- needs no migration.
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'session';
