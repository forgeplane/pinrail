-- The session whose agent stopped a run with `pinrail stop`; none for a run
-- the person stopped, or one that ended by itself.
CREATE TABLE run_stops (
  run_id TEXT PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  session TEXT NOT NULL,
  FOREIGN KEY (agent, session) REFERENCES sessions (agent, id) ON DELETE CASCADE
);
-- the messages a session's agent sent other sessions
CREATE INDEX session_messages_from ON session_messages (from_agent, from_session);
