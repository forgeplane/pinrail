-- A message the person sent to a session and the agents under it is one
-- message in that session, and a copy of it in each of the others.
ALTER TABLE session_messages ADD COLUMN copy_of INTEGER
  REFERENCES session_messages (id) ON DELETE SET NULL;
CREATE INDEX session_messages_copies ON session_messages (copy_of) WHERE copy_of IS NOT NULL;
-- Whether the session that started this one was told of the message, which
-- it is of the person's messages. Those sent before this are not told.
ALTER TABLE session_messages ADD COLUMN parent_told INTEGER NOT NULL DEFAULT 1;
CREATE INDEX session_messages_untold ON session_messages (agent, session) WHERE parent_told = 0;
