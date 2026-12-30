-- The repository a chat's agent was last seen working in, which the person
-- can move the chat to, and whether they chose to keep it as a chat.
CREATE TABLE chat_repos (
  agent   TEXT NOT NULL,
  session TEXT NOT NULL,
  repo    TEXT NOT NULL,
  ref     TEXT,
  folder  TEXT NOT NULL,
  kept    INTEGER NOT NULL DEFAULT 0 CHECK (kept IN (0, 1)),
  PRIMARY KEY (agent, session),
  FOREIGN KEY (agent, session) REFERENCES sessions (agent, id) ON DELETE CASCADE
);
