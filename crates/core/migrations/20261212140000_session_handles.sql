-- The handle a session was started with by the session that started it,
-- which that session names it by in pinrail send, session, output and
-- stop. A handle never changes, and it is unique among the running
-- sessions of one parent, which starting a session checks.
CREATE TABLE session_handles (
  agent          TEXT NOT NULL,
  session        TEXT NOT NULL,
  parent_agent   TEXT NOT NULL,
  parent_session TEXT NOT NULL,
  handle         TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (agent, session),
  FOREIGN KEY (agent, session) REFERENCES sessions (agent, id) ON DELETE CASCADE,
  FOREIGN KEY (parent_agent, parent_session) REFERENCES sessions (agent, id) ON DELETE CASCADE
);
CREATE INDEX session_handles_parent ON session_handles (parent_agent, parent_session, handle);
