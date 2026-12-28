-- The messages taken back before the agent received them, so that whoever
-- sent one can read what became of it. A new message never takes the id of
-- one of these.
CREATE TABLE withdrawn_messages (
  id           INTEGER PRIMARY KEY,
  agent        TEXT NOT NULL,
  session      TEXT NOT NULL,
  text         TEXT NOT NULL,
  sent_by      TEXT NOT NULL,
  sent_at      TEXT NOT NULL,
  from_agent   TEXT,
  from_session TEXT,
  withdrawn_at TEXT NOT NULL,
  FOREIGN KEY (agent, session) REFERENCES sessions (agent, id) ON DELETE CASCADE
);
CREATE INDEX withdrawn_messages_session ON withdrawn_messages (agent, session);
