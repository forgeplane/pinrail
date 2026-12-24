-- The agent processes that run outside Pinrail, such as in the person's own
-- terminal, each with the session it last reported. Two processes can hold
-- one session, and the session goes on until the last of them ends. The
-- processes of Pinrail's own runs are in `runs`.
CREATE TABLE outside_processes (
  pid          INTEGER NOT NULL,
  proc_started TEXT NOT NULL,
  agent        TEXT NOT NULL,
  session      TEXT NOT NULL,
  PRIMARY KEY (pid, proc_started),
  FOREIGN KEY (agent, session) REFERENCES sessions (agent, id) ON DELETE CASCADE
);
CREATE INDEX outside_processes_by_session ON outside_processes (agent, session);

-- the processes known before this table, of sessions with no run that lives
INSERT OR REPLACE INTO outside_processes (pid, proc_started, agent, session)
SELECT p.pid, p.proc_started, p.agent, p.session FROM session_presence p
WHERE p.state != 'stopped' AND p.pid IS NOT NULL AND p.proc_started IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM run_sessions b JOIN runs r ON r.id = b.run_id
                  WHERE b.agent = p.agent AND b.session = p.session
                    AND b.unbound_at IS NULL AND r.state != 'ended')
ORDER BY p.updated_at;
