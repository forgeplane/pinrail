-- The session of the agent that started a run, when an agent started it
-- with `pinrail start` from its own session. The link goes with the run,
-- and with the parent session.
CREATE TABLE run_parents (
  run_id  TEXT PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  agent   TEXT NOT NULL,
  session TEXT NOT NULL,
  FOREIGN KEY (agent, session) REFERENCES sessions (agent, id) ON DELETE CASCADE
);
CREATE INDEX run_parents_session ON run_parents (agent, session);

-- The session of the agent that sent a message with `pinrail send`, by
-- Pinrail's id; none for a message the person sent.
ALTER TABLE session_messages ADD COLUMN from_agent TEXT;
ALTER TABLE session_messages ADD COLUMN from_session TEXT;
